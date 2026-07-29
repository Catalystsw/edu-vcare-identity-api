import {AppError} from "../../lib/error/AppError";

/**
 * Module-local error (§6/§15; name = `code` in the envelope). Everything else the
 * `/internal/*` surface throws is reused: `ServiceUnauthorizedError` /
 * `ServiceForbiddenError` from `lib/auth/errors.ts`, `ValidationError` /
 * `IdempotencyKeyRequired` / `RateLimited` from the shared middleware, and
 * `UserNotFound` / `InvalidStatusTransition` from module 5's `app/users/errors.ts`.
 *
 * Wording is deliberately GENERIC — it never reveals whether the `client_id` or the
 * `client_secret` was wrong (no field enumeration, spec §4.1/§7).
 */
export const InvalidServiceCredentialsError = new AppError("Invalid client credentials", 401, "InvalidServiceCredentials");
