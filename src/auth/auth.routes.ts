/*  Rutas de autenticación. Se montan en /api/auth (ver routes/index.ts). */

import { Router } from "express";
import rateLimit from "express-rate-limit";
import { register, login, logout } from "./auth.controller";

export const LOGIN_RULES = {
    maxFailedAttempts: 5,
    windowMinutes: 15,
} as const;

/*  Límite de intentos fallidos de login, contra la fuerza bruta (probar
    contraseñas una tras otra contra una cuenta).

    - Se cuenta por EMAIL, no por IP: detrás de Vercel y Railway todos los
      pedidos llegan con la IP del proxy, así que contar por IP bloquearía
      el login de todos los usuarios a la vez.
    - Solo cuentan los intentos fallidos (skipSuccessfulRequests): un login
      correcto no suma.
    - Superado el límite, responde 429 durante el resto de la ventana, aunque
      la contraseña sea correcta.
    - El email se normaliza igual que en el controller (trim + minúsculas):
      "Ana@Mail.com " y "ana@mail.com" son la misma cuenta.
    - Un body sin email no se cuenta: el controller responde 400 igual.
    - Los contadores viven en memoria: se reinician con cada deploy. Alcanza
      con una sola instancia de la API, como hoy en Railway. */
const loginLimiter = rateLimit({
    windowMs: LOGIN_RULES.windowMinutes * 60 * 1000,
    limit: LOGIN_RULES.maxFailedAttempts,
    skipSuccessfulRequests: true,
    skip: (req) => typeof req.body?.email !== "string" || !req.body.email.trim(),
    keyGenerator: (req) => req.body.email.trim().toLowerCase(),
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: {
        message: `Demasiados intentos fallidos. Probá de nuevo en ${LOGIN_RULES.windowMinutes} minutos`,
    },
});

const router = Router();

/**
 * @swagger
 * /api/auth/register:
 *   post:
 *     summary: Registra un usuario y crea su billetera
 *     tags: [Autenticación]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, email, password]
 *             properties:
 *               name:
 *                 type: string
 *                 example: Ana Pérez
 *               email:
 *                 type: string
 *                 example: ana@mail.com
 *               password:
 *                 type: string
 *                 minLength: 8
 *                 example: "12345678"
 *     responses:
 *       201:
 *         description: Usuario registrado, con la sesión ya iniciada (setea la cookie jetty_session). Arranca con 1.000 USD.
 *         headers:
 *           Set-Cookie:
 *             $ref: '#/components/headers/SessionCookie'
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AuthResponse'
 *       400:
 *         description: Datos inválidos
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       409:
 *         description: El email ya está registrado
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post("/register", register);

/**
 * @swagger
 * /api/auth/login:
 *   post:
 *     summary: Inicia sesión con email y contraseña
 *     tags: [Autenticación]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email:
 *                 type: string
 *                 example: ana@mail.com
 *               password:
 *                 type: string
 *                 example: "12345678"
 *     responses:
 *       200:
 *         description: Sesión iniciada (setea la cookie jetty_session)
 *         headers:
 *           Set-Cookie:
 *             $ref: '#/components/headers/SessionCookie'
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AuthResponse'
 *       400:
 *         description: Falta el email o la contraseña
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         description: Credenciales incorrectas (mismo mensaje si el email no existe)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       429:
 *         description: 5 intentos fallidos con ese email en los últimos 15 minutos. Bloquea también un login correcto hasta que pase la ventana.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post("/login", loginLimiter, login);

/**
 * @swagger
 * /api/auth/logout:
 *   post:
 *     summary: Cierra la sesión (borra la cookie)
 *     description: No exige sesión. Si no había, igual responde 204.
 *     tags: [Autenticación]
 *     responses:
 *       204:
 *         description: Sesión cerrada
 */
router.post("/logout", logout);

export default router;
