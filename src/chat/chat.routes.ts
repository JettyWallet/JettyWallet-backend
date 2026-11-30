import { Router } from "express";
import rateLimit from "express-rate-limit";
import { authMiddleware } from "../middlewares/auth.middleware";
import { chat } from "./chat.controller";

const router = Router();

/**
 * @openapi
 * /api/chat:
 *   post:
 *     summary: Consulta al asistente de JettyWallet
 *     tags: [Chat]
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [message]
 *             properties:
 *               message:
 *                 type: string
 *                 maxLength: 500
 *     responses:
 *       200:
 *         description: Respuesta del asistente
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 reply:
 *                   type: string
 *       400:
 *         description: Mensaje vacío o de más de 500 caracteres
 *       401:
 *         description: Sesión inválida o vencida
 *       429:
 *         description: Más de 10 mensajes por minuto
 *       503:
 *         description: El asistente no está disponible
 */

// Límite por usuario: 10 mensajes por minuto, así no se gasta la cuota de Gemini.
const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  keyGenerator: (req) => req.userId ?? "sin-sesion",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Demasiados mensajes, probá en un minuto" },
});

router.post("/", authMiddleware, chatLimiter, chat);

export default router;