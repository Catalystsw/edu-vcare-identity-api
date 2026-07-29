import {AppError} from "../../lib/error/AppError";

/**
 * Stable AppError instance local to the password-management module (§6/§15; name =
 * `code` in the envelope). Only `TokenExpiredOrUsed` is module-local; `ValidationError`,
 * `IdempotencyKeyRequired`, `RateLimited`, `Unauthenticated`, and `InvalidCredentials`
 * are reused from `lib/*` / `auth`. The single 410 intentionally does not distinguish
 * unknown / expired / consumed (no enumeration, §7).
 */
export const TokenExpiredOrUsedError = new AppError(
    "Reset token is invalid, expired, or already used",
    410,
    "TokenExpiredOrUsed",
);
