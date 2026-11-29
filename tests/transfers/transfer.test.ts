/*  POST /api/transfers.
    El caso sin sesión no necesita base de datos; el resto se saltea
    si no hay DATABASE_URL_TEST configurada.

    Ana y Bruno arrancan con 1.000 USD cada uno (saldo de bienvenida).
    Las notificaciones se reemplazan por funciones simuladas: así se puede
    verificar a quién se avisa y con qué datos, sin pasar por SES. */

import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../src/app";
import {
    notifyTransferReceived,
    notifyTransferSent,
} from "../../src/notifications/notification.service";
import { closeDatabase, hasTestDatabase, pool, resetDatabase } from "../helpers/db";

vi.mock("../../src/notifications/notification.service", () => ({
    notifyTransferSent: vi.fn(async () => undefined),
    notifyTransferReceived: vi.fn(async () => undefined),
}));

const ana = { name: "Ana Pérez", email: "ana@mail.com", password: "12345678" };
const bruno = { name: "Bruno Gil", email: "bruno@mail.com", password: "12345678" };

// "Navegador" con la sesión ya iniciada (el registro inicia la sesión).
const loggedInBrowser = async (user: typeof ana) => {
    const browser = request.agent(app);
    await browser.post("/api/auth/register").send(user).expect(201);
    return browser;
};

type Browser = Awaited<ReturnType<typeof loggedInBrowser>>;

const transfer = (browser: Browser, email: unknown, currency: unknown, amount: unknown) =>
    browser.post("/api/transfers").send({ email, currency, amount });

const balanceOf = async (email: string, currency: string): Promise<number> => {
    const { rows } = await pool.query<{ amount: string }>(
        `SELECT b.amount
         FROM balances b
         JOIN wallets w ON w.id = b.wallet_id
         JOIN users u ON u.id = w.user_id
         WHERE u.email = $1 AND b.currency_code = $2`,
        [email, currency]
    );
    return Number(rows[0].amount);
};

const transferCount = async (): Promise<number> => {
    const { rows } = await pool.query<{ count: string }>(
        "SELECT count(*) FROM transactions WHERE type IN ('transfer_out', 'transfer_in')"
    );
    return Number(rows[0].count);
};

describe("POST /api/transfers sin base de datos", () => {
    it("sin sesión responde 401", async () => {
        const res = await request(app)
            .post("/api/transfers")
            .send({ email: bruno.email, currency: "USD", amount: 100 });

        expect(res.status).toBe(401);
    });
});

describe.skipIf(!hasTestDatabase)("POST /api/transfers", () => {
    let anaBrowser: Browser;

    beforeEach(async () => {
        await resetDatabase();
        vi.clearAllMocks();
        anaBrowser = await loggedInBrowser(ana);
        await request(app).post("/api/auth/register").send(bruno).expect(201);
    });

    afterAll(closeDatabase);

    it("debita a quien envía, acredita a quien recibe y devuelve el movimiento y el saldo", async () => {
        const res = await transfer(anaBrowser, bruno.email, "USD", 250.5);

        expect(res.status).toBe(201);
        expect(res.body.balance).toEqual({ currency: "USD", amount: 749.5 });
        expect(res.body.transaction).toMatchObject({
            type: "transfer_out",
            fromCurrency: "USD",
            fromAmount: 250.5,
            toCurrency: "USD",
            toAmount: 250.5,
            description: "Transferencia a Bruno Gil",
        });
        expect(typeof res.body.transaction.id).toBe("string");
        expect(await balanceOf(ana.email, "USD")).toBe(749.5);
        expect(await balanceOf(bruno.email, "USD")).toBe(1250.5);
    });

    it("registra los dos movimientos unidos por el mismo reference_id", async () => {
        await transfer(anaBrowser, bruno.email, "USD", 100).expect(201);

        const { rows } = await pool.query(
            `SELECT t.type, u.email AS owner, cu.email AS counterparty,
                    t.reference_id, t.amount_from::text, t.amount_to::text,
                    t.fee_amount::text, t.rate, t.description
             FROM transactions t
             JOIN wallets w ON w.id = t.wallet_id
             JOIN users u ON u.id = w.user_id
             JOIN wallets cw ON cw.id = t.counterparty_wallet_id
             JOIN users cu ON cu.id = cw.user_id
             WHERE t.type IN ('transfer_out', 'transfer_in')
             ORDER BY t.type DESC`
        );

        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({
            type: "transfer_out",
            owner: ana.email,
            counterparty: bruno.email,
            description: "Transferencia a Bruno Gil",
        });
        expect(rows[1]).toMatchObject({
            type: "transfer_in",
            owner: bruno.email,
            counterparty: ana.email,
            description: "Transferencia de Ana Pérez",
        });
        for (const row of rows) {
            expect(row).toMatchObject({
                amount_from: "100.00",
                amount_to: "100.00",
                fee_amount: "0.00",
                rate: null,
            });
        }
        expect(rows[0].reference_id).toBe(rows[1].reference_id);
    });

    it("quien recibe ve el transfer_in en su historial", async () => {
        await transfer(anaBrowser, bruno.email, "USD", 100).expect(201);
        const brunoBrowser = request.agent(app);
        await brunoBrowser
            .post("/api/auth/login")
            .send({ email: bruno.email, password: bruno.password })
            .expect(200);

        const res = await brunoBrowser.get("/api/transactions").query({ type: "transfer_in" });

        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(1);
        expect(res.body[0]).toMatchObject({
            type: "transfer_in",
            toCurrency: "USD",
            toAmount: 100,
            description: "Transferencia de Ana Pérez",
        });
    });

    it("avisa por mail a las dos partes", async () => {
        await transfer(anaBrowser, bruno.email, "USD", 100).expect(201);

        expect(notifyTransferSent).toHaveBeenCalledTimes(1);
        expect(notifyTransferSent).toHaveBeenCalledWith(
            expect.objectContaining({ email: ana.email, name: ana.name }),
            { amount: 100, currency: "USD", recipientName: "Bruno Gil" }
        );
        expect(notifyTransferReceived).toHaveBeenCalledTimes(1);
        expect(notifyTransferReceived).toHaveBeenCalledWith(
            expect.objectContaining({ email: bruno.email, name: bruno.name }),
            { amount: 100, currency: "USD", senderName: "Ana Pérez" }
        );
    });

    it("normaliza el email y acepta la moneda en minúsculas", async () => {
        const res = await transfer(anaBrowser, "  BRUNO@Mail.com ", " usd ", 10);

        expect(res.status).toBe(201);
        expect(await balanceOf(bruno.email, "USD")).toBe(1010);
    });

    it("permite transferir todo el saldo (queda en 0)", async () => {
        const res = await transfer(anaBrowser, bruno.email, "USD", 1000);

        expect(res.status).toBe(201);
        expect(res.body.balance).toEqual({ currency: "USD", amount: 0 });
        expect(await balanceOf(bruno.email, "USD")).toBe(2000);
    });

    it("rechaza con 422 si no alcanza el saldo, sin tocar nada ni mandar mails", async () => {
        const res = await transfer(anaBrowser, bruno.email, "USD", 1000.01);

        expect(res.status).toBe(422);
        expect(res.body).toEqual({
            message: "No tenés saldo suficiente en USD para esta transferencia",
        });
        expect(await balanceOf(ana.email, "USD")).toBe(1000);
        expect(await balanceOf(bruno.email, "USD")).toBe(1000);
        expect(await transferCount()).toBe(0);
        expect(notifyTransferSent).not.toHaveBeenCalled();
        expect(notifyTransferReceived).not.toHaveBeenCalled();
    });

    it("rechaza con 422 si no hay saldo en esa moneda (la moneda no se convierte)", async () => {
        const res = await transfer(anaBrowser, bruno.email, "ARS", 1);

        expect(res.status).toBe(422);
        expect(res.body).toEqual({
            message: "No tenés saldo suficiente en ARS para esta transferencia",
        });
    });

    it("transferirse a uno mismo responde 400 con el mismo mensaje que el lookup", async () => {
        const res = await transfer(anaBrowser, " ANA@mail.com", "USD", 10);

        expect(res.status).toBe(400);
        expect(res.body).toEqual({ message: "No podés transferirte a vos mismo" });
        expect(await balanceOf(ana.email, "USD")).toBe(1000);
    });

    it("un destinatario inexistente responde 404 con el mismo mensaje que el lookup", async () => {
        const res = await transfer(anaBrowser, "nadie@mail.com", "USD", 10);

        expect(res.status).toBe(404);
        expect(res.body).toEqual({ message: "No existe un usuario con ese email" });
        expect(await transferCount()).toBe(0);
    });

    it.each([
        ["ausente", undefined],
        ["vacío", "   "],
        ["que no es texto", 42],
    ])("rechaza con 400 un email %s", async (_caso, email) => {
        const res = await transfer(anaBrowser, email, "USD", 10);

        expect(res.status).toBe(400);
        expect(res.body).toEqual({ message: "Indicá el email del destinatario" });
    });

    it.each([
        ["mal formada", "dolar"],
        ["ausente", undefined],
    ])("rechaza con 400 una moneda %s", async (_caso, currency) => {
        const res = await transfer(anaBrowser, bruno.email, currency, 10);

        expect(res.status).toBe(400);
        expect(res.body).toEqual({ message: "Indicá una moneda válida (ARS, COP, EUR o USD)" });
    });

    it("rechaza con 400 una moneda que Jetty no maneja", async () => {
        const res = await transfer(anaBrowser, bruno.email, "BTC", 10);

        expect(res.status).toBe(400);
        expect(res.body).toEqual({ message: "No se puede transferir en BTC" });
    });

    it.each([
        ["cero", 0],
        ["negativo", -50],
        ["más de 2 decimales", 10.555],
        ["texto", "100"],
        ["ausente", undefined],
    ])("rechaza con 400 un monto %s", async (_caso, amount) => {
        const res = await transfer(anaBrowser, bruno.email, "USD", amount);

        expect(res.status).toBe(400);
        expect(res.body).toEqual({
            message: "El monto tiene que ser un número mayor a 0 con hasta 2 decimales",
        });
    });

    it("dos transferencias simultáneas que juntas superan el saldo: solo pasa una", async () => {
        const responses = await Promise.all([
            transfer(anaBrowser, bruno.email, "USD", 600),
            transfer(anaBrowser, bruno.email, "USD", 600),
        ]);

        expect(responses.map((res) => res.status).sort()).toEqual([201, 422]);
        expect(await balanceOf(ana.email, "USD")).toBe(400);
        expect(await balanceOf(bruno.email, "USD")).toBe(1600);
        expect(await transferCount()).toBe(2);
    });

    it("transferencias simultáneas en sentidos opuestos no se traban (sin deadlock)", async () => {
        const brunoBrowser = request.agent(app);
        await brunoBrowser
            .post("/api/auth/login")
            .send({ email: bruno.email, password: bruno.password })
            .expect(200);

        const responses = await Promise.all(
            Array.from({ length: 6 }, (_, i) =>
                i % 2 === 0
                    ? transfer(anaBrowser, bruno.email, "USD", 10)
                    : transfer(brunoBrowser, ana.email, "USD", 25)
            )
        );

        expect(responses.every((res) => res.status === 201)).toBe(true);
        expect(await transferCount()).toBe(12);
        // Ana: -3 x 10 + 3 x 25. Bruno: al revés.
        expect(await balanceOf(ana.email, "USD")).toBe(1045);
        expect(await balanceOf(bruno.email, "USD")).toBe(955);
    });

    it("si falla el registro de un movimiento, nada cambia (rollback)", async () => {
        // Restricción temporal que hace fallar el INSERT del transfer_in,
        // después del débito, el crédito y el transfer_out.
        await pool.query(
            "ALTER TABLE transactions ADD CONSTRAINT test_block_transfer_in CHECK (type <> 'transfer_in') NOT VALID"
        );

        try {
            const res = await transfer(anaBrowser, bruno.email, "USD", 100);

            expect(res.status).toBe(500);
            expect(await balanceOf(ana.email, "USD")).toBe(1000);
            expect(await balanceOf(bruno.email, "USD")).toBe(1000);
            expect(await transferCount()).toBe(0);
            expect(notifyTransferSent).not.toHaveBeenCalled();
        } finally {
            await pool.query("ALTER TABLE transactions DROP CONSTRAINT test_block_transfer_in");
        }
    });

    it("si el usuario de la sesión ya no existe responde 401", async () => {
        await pool.query("TRUNCATE transactions, balances, wallets, users CASCADE");

        const res = await transfer(anaBrowser, bruno.email, "USD", 10);

        expect(res.status).toBe(401);
        expect(res.body).toEqual({ message: "Token inválido o vencido" });
    });
});
