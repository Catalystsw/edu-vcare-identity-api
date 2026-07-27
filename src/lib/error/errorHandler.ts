import type {Request, Response, NextFunction} from "express";
import {logger} from "../logger/logger";
import {AppError} from "./AppError";

/**
 * Terminal error middleware. Emits the ONE platform error envelope (§15):
 *   { success:false, error:{ code, message, correlationId } }
 * Non-operational errors are logged with their stack and reported generically.
 */
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
    const isAppError = err instanceof AppError;
    const statusCode = isAppError ? err.statusCode : 500;
    const operational = isAppError && err.isOperational;
    const message = err instanceof Error ? err.message : "Unknown error";
    const code = isAppError ? err.code : "InternalServerError";
    const stack = err instanceof Error ? err.stack : undefined;

    logger.error(message, {
        statusCode,
        code,
        stack,
        operational,
        correlationId: req.correlationId,
    });

    const clientMessage = operational ? message : "Something went wrong";
    const clientCode = operational ? code : "InternalServerError";

    res.status(statusCode).json({
        success: false,
        error: {
            code: clientCode,
            message: clientMessage,
            correlationId: req.correlationId ?? null,
        },
    });
}
