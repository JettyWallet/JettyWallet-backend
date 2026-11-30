/*  Rutas de transferencias. Se montan en /api/transfers (ver routes/index.ts)
    y requieren sesión. */

import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { postTransfer } from "./transfer.controller";

const router = Router();

/**
 * @swagger
 * /api/transfers:
 *   post:
 *     summary: Transfiere saldo a otro usuario de Jetty, identificado por su email
 *     description: >
 *       La moneda no cambia (si se envían ARS, llegan ARS). Sin comisión y sin
 *       máximo: el límite es el saldo disponible. Quien recibe ve un movimiento
 *       transfer_in en su historial, y las dos partes reciben un mail.
 *     tags: [Operaciones]
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, currency, amount]
 *             properties:
 *               email:
 *                 type: string
 *                 description: Email del destinatario (se normaliza, sin espacios y en minúsculas)
 *                 example: bruno@mail.com
 *               currency:
 *                 type: string
 *                 example: ARS
 *               amount:
 *                 type: number
 *                 description: Mayor a 0, hasta 2 decimales
 *                 example: 5000
 *     responses:
 *       201:
 *         description: Transferencia realizada
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/TransferResponse'
 *       400:
 *         description: Email, moneda o monto inválidos, o el email es el propio
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Sin sesión, o sesión inválida o vencida
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       404:
 *         description: No existe un usuario con ese email
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       422:
 *         description: Saldo insuficiente en esa moneda
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post("/", authMiddleware, postTransfer);

export default router;
