/**
 * Single error type thrown across the service. `code` is the stable, machine-
 * readable error name that appears in the platform error envelope (§15); it
 * defaults to the message so terse constructions still yield a usable code:
 *
 *   export const InvalidCredentialsError = new AppError("InvalidCredentials", 401);
 */
export class AppError extends Error {
    readonly statusCode: number;
    readonly code: string;
    readonly isOperational: boolean;

    constructor(message: string, statusCode = 500, code?: string, isOperational = true) {
        super(message);
        this.name = "AppError";
        this.statusCode = statusCode;
        this.code = code ?? message;
        this.isOperational = isOperational;

        Error.captureStackTrace(this, this.constructor);
    }
}
