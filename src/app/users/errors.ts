import {AppError} from "../../lib/error/AppError";

/**
 * Stable AppError instances local to the `users` module (§6/§15; name = `code` in the
 * envelope). Auth-infra errors (`Unauthenticated`, `Forbidden`) are reused from
 * `lib/auth/errors.ts`; `ValidationError`/`IdempotencyKeyRequired` come from the shared
 * validation/idempotency middleware. Only these two are module-local.
 */
export const UserNotFoundError = new AppError("User not found", 404, "UserNotFound");
export const InvalidStatusTransitionError = new AppError("User is already in that status", 400, "InvalidStatusTransition");
