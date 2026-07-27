import type {Request, Response, NextFunction} from "express";
import {UnauthenticatedError, ForbiddenError} from "./errors";

/**
 * Role guard (deny-by-default, §14). Pass the roles allowed on the route:
 *   router.patch("/users/:id/status", authenticate, restrictTo("admin"), ...)
 * Ownership (a user acting on their OWN resource) is resolved server-side in the
 * service, never here — this guard only checks the coarse role from the JWT.
 */
export function restrictTo(...roles: string[]) {
    return (req: Request, _res: Response, next: NextFunction): void => {
        if (!req.user) {
            return next(UnauthenticatedError);
        }
        if (!roles.includes(req.user.role)) {
            return next(ForbiddenError);
        }
        next();
    };
}
