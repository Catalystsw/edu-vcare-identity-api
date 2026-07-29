import {AppError} from "../../lib/error/AppError";

/**
 * Stable `auth` error instances (§6/§15). The name is the `code` in the envelope;
 * wording is stable. Auth-infra errors (Unauthenticated / InvalidToken) are reused
 * from lib/auth/errors.ts.
 */
export const InvalidCredentialsError = new AppError("Invalid email or password", 401, "InvalidCredentials");
export const EmailInUseError = new AppError("Email already in use", 409, "EmailInUse");
export const UserNotFoundError = new AppError("User not found", 404, "UserNotFound");
