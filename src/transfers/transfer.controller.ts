/*  Controlador de transferencias. Valida el body y delega en el servicio.
    Que el destinatario exista y no sea uno mismo lo controla el servicio. */

import { Request, Response } from "express";
import { AppError } from "../utils/appError";
import { INVALID_AMOUNT_MESSAGE, isValidMoneyAmount, parseCurrencyCode } from "../utils/validation";
import { createTransfer } from "./transfer.service";

export const postTransfer = async (req: Request, res: Response) => {
    if (!req.userId) {
        throw new AppError("Token inválido o vencido", 401);
    }

    const { email, currency, amount } = req.body ?? {};

    if (typeof email !== "string" || !email.trim()) {
        throw new AppError("Indicá el email del destinatario", 400);
    }

    const currencyCode = parseCurrencyCode(currency);
    if (!currencyCode) {
        throw new AppError("Indicá una moneda válida (ARS, COP, EUR o USD)", 400);
    }

    if (!isValidMoneyAmount(amount)) {
        throw new AppError(INVALID_AMOUNT_MESSAGE, 400);
    }

    res.status(201).json(await createTransfer(req.userId, email, currencyCode, amount));
};
