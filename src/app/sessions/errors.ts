import {AppError} from "../../lib/error/AppError";

/**
 * Stable AppError instances local to the sessions module (§6/§15; name = `code` in
 * the envelope). Auth-infra errors (`InvalidToken`, `Unauthenticated`, `Forbidden`)
 * are reused from `lib/auth/errors.ts`; only `NotFound` is module-local — raised when
 * an admin targets a `:id` with no live user on the session list/revoke surfaces.
 */
export const NotFoundError = new AppError("User not found", 404, "NotFound");
