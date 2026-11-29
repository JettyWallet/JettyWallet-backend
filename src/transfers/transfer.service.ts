/*  Transferencias: pasar saldo de un usuario de Jetty a otro, en la misma moneda. */

import { randomUUID } from "node:crypto";
import { PoolClient } from "pg";
import pool from "../config/database";
import { TRANSFER_RULES } from "../config/wallet";
import { notifyTransferReceived, notifyTransferSent } from "../notifications/notification.service";
import { AppError } from "../utils/appError";
import { withTransaction } from "../utils/withTransaction";
import {
    TRANSACTION_COLUMNS,
    TransactionDto,
    TransactionRow,
    toTransactionDto,
} from "../wallet/transaction.dto";

export interface TransferResult {
    transaction: TransactionDto;
    // Saldo de quien envía en esa moneda, después de la transferencia.
    balance: { currency: string; amount: number };
}

// Una de las dos partes de la transferencia, con lo necesario para mover
// el saldo (walletId) y para los textos y los mails (name, email).
interface Party {
    userId: string;
    walletId: string;
    name: string;
    email: string;
}

const PARTY_COLUMNS = "u.id AS user_id, w.id AS wallet_id, u.name, u.email";

interface PartyRow {
    user_id: string;
    wallet_id: string;
    name: string;
    email: string;
}

const toParty = (row: PartyRow): Party => ({
    userId: row.user_id,
    walletId: row.wallet_id,
    name: row.name,
    email: row.email,
});

// Quien envía es el usuario de la sesión. Si no aparece, el usuario del token
// ya no existe: se trata como sesión inválida, igual que en /me.
const findSender = async (client: PoolClient, userId: string): Promise<Party> => {
    const { rows } = await client.query<PartyRow>(
        `SELECT ${PARTY_COLUMNS}
         FROM users u JOIN wallets w ON w.user_id = u.id
         WHERE u.id = $1`,
        [userId]
    );
    if (rows.length === 0) {
        throw new AppError("Token inválido o vencido", 401);
    }
    return toParty(rows[0]);
};

// Mismas reglas y mensajes que GET /api/users/lookup: el front ya buscó al
// destinatario, pero acá se vuelve a validar (pudo cambiar algo en el medio).
const findRecipient = async (
    client: PoolClient,
    senderId: string,
    email: string
): Promise<Party> => {
    const { rows } = await client.query<PartyRow>(
        `SELECT ${PARTY_COLUMNS}
         FROM users u JOIN wallets w ON w.user_id = u.id
         WHERE u.email = $1`,
        [email.trim().toLowerCase()]
    );
    if (rows.length === 0) {
        throw new AppError("No existe un usuario con ese email", 404);
    }
    if (rows[0].user_id === senderId) {
        throw new AppError("No podés transferirte a vos mismo", 400);
    }
    return toParty(rows[0]);
};

// Registra el movimiento de UNA de las dos billeteras. Forma de las
// transferencias (ver migración 007): misma moneda en from y to, sin
// cotización, apuntando a la otra billetera y con el reference_id compartido.
const insertTransferMovement = async (
    client: PoolClient,
    data: {
        type: "transfer_out" | "transfer_in";
        walletId: string;
        counterpartyWalletId: string;
        currency: string;
        amountText: string;
        referenceId: string;
        description: string;
    }
): Promise<TransactionRow> => {
    const { rows } = await client.query<TransactionRow>(
        `INSERT INTO transactions
             (wallet_id, type, currency_from, amount_from, currency_to, amount_to,
              counterparty_wallet_id, reference_id, description)
         VALUES ($1, $2, $3, $4, $3, $4, $5, $6, $7)
         RETURNING ${TRANSACTION_COLUMNS}`,
        [
            data.walletId,
            data.type,
            data.currency,
            data.amountText,
            data.counterpartyWalletId,
            data.referenceId,
            data.description,
        ]
    );
    return rows[0];
};

/*  Transfiere `amount` de `currency` del usuario `senderId` al usuario con `email`.

    Pasos:
    1. Verifica que la moneda esté activa (si no, 400).
    2. En una transacción:
       a. Busca a quien envía y a quien recibe (404 si no existe, 400 si es uno mismo).
       b. Bloquea las dos filas de saldo, siempre en el mismo orden (por id de
          billetera). Si Ana le transfiere a Bruno y Bruno a Ana al mismo tiempo,
          la segunda espera a la primera en lugar de quedar trabadas (deadlock).
       c. Debita solo si alcanza el saldo (amount >= $). Si no, 422.
       d. Acredita a quien recibe.
       e. Registra los dos movimientos (transfer_out y transfer_in) unidos por
          el mismo reference_id.
       Si algo falla, el ROLLBACK deshace todo: nunca hay débito sin crédito.
    3. Ya confirmada, avisa por mail a las dos partes, sin esperar la respuesta
       de SES (ver abajo).

    `amount` llega validado (positivo, hasta 2 decimales), la moneda con
    formato válido y el email no vacío (lo controla el controller). */
export const createTransfer = async (
    senderId: string,
    email: string,
    currency: string,
    amount: number
): Promise<TransferResult> => {
    const active = await pool.query("SELECT 1 FROM currencies WHERE code = $1 AND is_active", [
        currency,
    ]);
    if (active.rowCount === 0) {
        throw new AppError(`No se puede transferir en ${currency}`, 400);
    }

    // Texto con 2 decimales: PostgreSQL lo guarda exacto en NUMERIC.
    const amountText = amount.toFixed(2);

    const { result, sender, recipient } = await withTransaction(async (client) => {
        const sender = await findSender(client, senderId);
        const recipient = await findRecipient(client, senderId, email);

        await client.query(
            `SELECT 1 FROM balances
             WHERE currency_code = $1 AND wallet_id = ANY($2::uuid[])
             ORDER BY wallet_id
             FOR UPDATE`,
            [currency, [sender.walletId, recipient.walletId]]
        );

        // El WHERE amount >= $3 hace la verificación y el débito en un solo paso.
        const debited = await client.query<{ amount: string }>(
            `UPDATE balances
             SET amount = amount - $3::numeric
             WHERE wallet_id = $1 AND currency_code = $2 AND amount >= $3::numeric
             RETURNING amount`,
            [sender.walletId, currency, amountText]
        );
        if (debited.rowCount === 0) {
            throw new AppError(
                `No tenés saldo suficiente en ${currency} para esta transferencia`,
                422
            );
        }

        const credited = await client.query(
            `UPDATE balances
             SET amount = amount + $3::numeric
             WHERE wallet_id = $1 AND currency_code = $2`,
            [recipient.walletId, currency, amountText]
        );
        // Una billetera tiene saldo en todas las monedas activas desde que se crea.
        // Si falta la fila, es un dato roto: se corta todo con un 500.
        if (credited.rowCount === 0) {
            throw new Error(`La billetera ${recipient.walletId} no tiene saldo en ${currency}`);
        }

        const referenceId = randomUUID();

        const sent = await insertTransferMovement(client, {
            type: "transfer_out",
            walletId: sender.walletId,
            counterpartyWalletId: recipient.walletId,
            currency,
            amountText,
            referenceId,
            description: TRANSFER_RULES.sentDescription(recipient.name),
        });

        await insertTransferMovement(client, {
            type: "transfer_in",
            walletId: recipient.walletId,
            counterpartyWalletId: sender.walletId,
            currency,
            amountText,
            referenceId,
            description: TRANSFER_RULES.receivedDescription(sender.name),
        });

        return {
            result: {
                transaction: toTransactionDto(sent),
                balance: { currency, amount: Number(debited.rows[0].amount) },
            },
            sender,
            recipient,
        };
    });

    // Mails de aviso. No se espera a SES: la transferencia ya está confirmada y
    // el usuario no tiene por qué esperar al mail. Estas funciones nunca lanzan
    // error (si SES falla, lo loguean), así que no hace falta un catch.
    void Promise.all([
        notifyTransferSent(sender, { amount, currency, recipientName: recipient.name }),
        notifyTransferReceived(recipient, { amount, currency, senderName: sender.name }),
    ]);

    return result;
};
