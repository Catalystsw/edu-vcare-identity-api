import {AppError} from "../../lib/error/AppError";

/**
 * Stable AppError instances local to the email-verification module (§6/§15; name =
 * `code` in the envelope). Only `TokenExpiredOrUsed` is module-local; `ValidationError`,
 * `IdempotencyKeyRequired`, and `RateLimited` are reused from `lib/*`. The single 410
 * intentionally does not distinguish unknown / expired / consumed (no enumeration, §7).
 */
export const TokenExpiredOrUsedError = new AppError(
    "Verification token is invalid, expired, or already used",
    410,
    "TokenExpiredOrUsed",
);
