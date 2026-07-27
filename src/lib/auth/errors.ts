import {AppError} from "../error/AppError";

/** Stable auth errors (§15) — same wording + status wherever thrown. */
export const UnauthenticatedError = new AppError("Not authenticated", 401, "Unauthenticated");
export const InvalidTokenError = new AppError("Invalid or expired token", 401, "InvalidToken");
export const ForbiddenError = new AppError("Not permitted", 403, "Forbidden");
export const ServiceUnauthorizedError = new AppError("Service authentication required", 401, "ServiceUnauthorized");
export const ServiceForbiddenError = new AppError("Service token out of scope", 403, "ServiceForbidden");
