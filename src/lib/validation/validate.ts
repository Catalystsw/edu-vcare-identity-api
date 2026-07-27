import {plainToInstance} from "class-transformer";
import {validate} from "class-validator";
import {AppError} from "../error/AppError";

/**
 * Validate a request body against a class-validator-decorated DTO (§8). Returns
 * a typed, transformed instance or throws AppError(400, "ValidationError").
 * Controllers call this before touching the service layer.
 */
export async function validateBody<T extends object>(
    DtoClass: new () => T,
    body: unknown,
): Promise<T> {
    const instance = plainToInstance(DtoClass, body ?? {}, {
        enableImplicitConversion: false,
    });

    const errors = await validate(instance, {
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
    });

    if (errors.length > 0) {
        const details = errors
            .flatMap((e) => Object.values(e.constraints ?? {}))
            .join("; ");
        throw new AppError(details || "Invalid request body", 400, "ValidationError");
    }

    return instance;
}
