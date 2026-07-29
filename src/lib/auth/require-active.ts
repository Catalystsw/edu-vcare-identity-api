import type {Request, Response, NextFunction} from "express";
import {UnauthenticatedError, ForbiddenError} from "./errors";

/**
 * Statuses that may NOT perform state-changing actions on Identity's own surface.
 * A suspended/rejected account still holds a valid, unexpired access token until it
 * expires; this guard reads the status carried in that verified JWT and blocks writes
 * so a suspended user cannot mutate their profile, change password, logout, or revoke
 * sessions (A01). `pending`/`active` pass. Runs AFTER `authenticate`.
 */
const BLOCKED_STATUSES = new Set(["suspended", "rejected"]);

/**
 * Deny-by-default write guard for Identity's own state-changing user routes
 * (PATCH /auth/me, POST /auth/change-password, POST /auth/logout,
 * DELETE /users/:id/sessions). Read-only routes and login/refresh are NOT gated —
 * refresh is where a revoked/suspended session is actually killed off.
 */
export function requireActive(req: Request, _res: Response, next: NextFunction): void {
    if (!req.user) {
        return next(UnauthenticatedError);
    }
    if (BLOCKED_STATUSES.has(req.user.status)) {
        return next(ForbiddenError);
    }
    next();
}
