import type {Request, Response, NextFunction} from "express";
import {verifyServiceToken} from "./service-token";
import {ServiceUnauthorizedError} from "../auth/errors";

/**
 * Guard for the network-isolated `/internal/*` surface (§14). Accepts ONLY a
 * bearer SERVICE token; rejects user tokens (a stolen user cookie can never
 * reach the internal surface) and never trusts a caller-supplied X-User-Id.
 */
export function requireServiceToken(req: Request, _res: Response, next: NextFunction): void {
    const header = req.header("authorization") ?? "";
    const [scheme, token] = header.split(" ");
    if (scheme?.toLowerCase() !== "bearer" || !token) {
        return next(ServiceUnauthorizedError);
    }

    try {
        const claims = verifyServiceToken(token);
        req.service = {clientId: claims.sub, scope: claims.scope};
        next();
    } catch {
        next(ServiceUnauthorizedError);
    }
}
