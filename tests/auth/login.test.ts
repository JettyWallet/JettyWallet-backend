/*  Login de usuarios contra PostgreSQL real.
    Se saltean si no hay DATABASE_URL_TEST configurada. */

import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import app from "../../src/app";
import { LOGIN_RULES } from "../../src/auth/auth.routes";
import { closeDatabase, hasTestDatabase, resetDatabase } from "../helpers/db";
import { sessionToken } from "../helpers/session";

const validUser = {
    name: "Ana Pérez",
    email: "ana@mail.com",
    password: "12345678",
};

describe.skipIf(!hasTestDatabase)("POST /api/auth/login", () => {
    beforeEach(async () => {
        await resetDatabase();
        await request(app).post("/api/auth/register").send(validUser);
    });

    it("con credenciales válidas devuelve solo el usuario (el token va en la cookie)", async () => {
        const res = await request(app)
            .post("/api/auth/login")
            .send({ email: validUser.email, password: validUser.password });

        expect(res.status).toBe(200);
        expect(res.body).toEqual({
            user: {
                id: expect.any(String),
                name: "Ana Pérez",
                email: "ana@mail.com",
                createdAt: expect.any(String),
            },
        });
        expect(sessionToken(res)).toBeDefined();
    });

    it("el token de la cookie contiene el id del usuario", async () => {
        const res = await request(app)
            .post("/api/auth/login")
            .send({ email: validUser.email, password: validUser.password });

        const payload = jwt.verify(sessionToken(res)!, process.env.JWT_SECRET!) as {
            userId: string;
        };
        expect(payload.userId).toBe(res.body.user.id);
    });

    it("normaliza el email (espacios y mayúsculas)", async () => {
        const res = await request(app)
            .post("/api/auth/login")
            .send({ email: "  ANA@mail.com ", password: validUser.password });

        expect(res.status).toBe(200);
    });

    it("con contraseña incorrecta responde 401", async () => {
        const res = await request(app)
            .post("/api/auth/login")
            .send({ email: validUser.email, password: "otra-clave" });

        expect(res.status).toBe(401);
        expect(res.body).toEqual({ message: "Credenciales incorrectas" });
    });

    it("con un email inexistente responde el mismo 401 (no revela qué emails existen)", async () => {
        const res = await request(app)
            .post("/api/auth/login")
            .send({ email: "no-existe@mail.com", password: validUser.password });

        expect(res.status).toBe(401);
        expect(res.body).toEqual({ message: "Credenciales incorrectas" });
    });

    it("sin email o contraseña responde 400", async () => {
        const res = await request(app)
            .post("/api/auth/login")
            .send({ email: validUser.email });

        expect(res.status).toBe(400);
        expect(res.body).toEqual({ message: "Ingresá email y contraseña" });
    });
});

// Una sola vez para todo el archivo: cerrar el pool en cada describe
// deja al siguiente sin conexión.
afterAll(closeDatabase);

/*  Límite de intentos fallidos. Los contadores viven en memoria y no se
    borran con resetDatabase, así que cada test usa su propio email. */
describe.skipIf(!hasTestDatabase)("POST /api/auth/login: límite de intentos fallidos", () => {
    const BLOCKED = {
        message: `Demasiados intentos fallidos. Probá de nuevo en ${LOGIN_RULES.windowMinutes} minutos`,
    };

    beforeEach(resetDatabase);

    const registerUser = async (email: string) => {
        await request(app)
            .post("/api/auth/register")
            .send({ name: "Ana Pérez", email, password: validUser.password })
            .expect(201);
    };

    const login = (email: string, password: string) =>
        request(app).post("/api/auth/login").send({ email, password });

    const failTimes = async (email: string, times: number) => {
        for (let i = 0; i < times; i++) {
            const res = await login(email, "otra-clave");
            expect(res.status).toBe(401);
        }
    };

    it("tras 5 intentos fallidos responde 429, aunque la contraseña sea correcta", async () => {
        await registerUser("bloqueo@mail.com");
        await failTimes("bloqueo@mail.com", LOGIN_RULES.maxFailedAttempts);

        const wrong = await login("bloqueo@mail.com", "otra-clave");
        const right = await login("bloqueo@mail.com", validUser.password);

        expect(wrong.status).toBe(429);
        expect(wrong.body).toEqual(BLOCKED);
        expect(right.status).toBe(429);
        expect(right.body).toEqual(BLOCKED);
        expect(sessionToken(right)).toBeUndefined();
    });

    it("los logins correctos no cuentan para el límite", async () => {
        await registerUser("correcta@mail.com");

        for (let i = 0; i < LOGIN_RULES.maxFailedAttempts + 3; i++) {
            const res = await login("correcta@mail.com", validUser.password);
            expect(res.status).toBe(200);
        }
        await failTimes("correcta@mail.com", LOGIN_RULES.maxFailedAttempts - 1);
        const res = await login("correcta@mail.com", validUser.password);

        expect(res.status).toBe(200);
    });

    it("cuenta por email: bloquear una cuenta no afecta a otra", async () => {
        await registerUser("victima@mail.com");
        await registerUser("otra@mail.com");
        await failTimes("victima@mail.com", LOGIN_RULES.maxFailedAttempts);

        const other = await login("otra@mail.com", validUser.password);

        expect(other.status).toBe(200);
    });

    it("el mismo email con mayúsculas o espacios cuenta como la misma cuenta", async () => {
        await registerUser("mayus@mail.com");
        await failTimes("MAYUS@mail.com", 2);
        await failTimes("  mayus@MAIL.com ", 3);

        const res = await login("mayus@mail.com", validUser.password);

        expect(res.status).toBe(429);
    });

    it("también limita los intentos con un email que no existe", async () => {
        await failTimes("fantasma@mail.com", LOGIN_RULES.maxFailedAttempts);

        const res = await login("fantasma@mail.com", "otra-clave");

        expect(res.status).toBe(429);
    });
});
