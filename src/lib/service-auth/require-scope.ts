import type {Request, Response, NextFunction} from "express";
import {ServiceUnauthorizedError, ServiceForbiddenError} from "../auth/errors";

/**
 * Scope guard for the `/internal/*` surface (spec §4.2). Layered AFTER
 * `requireServiceToken`, it enforces that the verified service token was granted the
 * scope the route requires — closing the gap where `requireServiceToken` captures
 * `req.service.scope` but nothing checks it. Deny-by-default (§14).
 *
 * Scope is read ONLY from the verified token (`req.service.scope`), never from client
 * input. If `req.service` is undefined (guard mis-ordered — `requireServiceToken` did
 * not run) it fails 401 rather than fail open.
 */
export function requireScope(scope: string): (req: Request, res: Response, next: NextFunction) => void {
    return (req, _res, next) => {
        if (!req.service) {
            return next(ServiceUnauthorizedError);
        }
        if (!req.service.scope.includes(scope)) {
            return next(ServiceForbiddenError);
        }
        next();
    };
}
