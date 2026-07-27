import type {Request, Response, NextFunction} from "express";
import jwt from "jsonwebtoken";
import {env} from "../config/env";
import type {AuthUser} from "../types/express";
import {UnauthenticatedError, InvalidTokenError} from "./errors";

/** Name of the httpOnly cookie carrying the access-token JWT. */
export const ACCESS_COOKIE = "access_token";

/**
 * Verifies the access-token cookie locally with the RS256 public key and
 * attaches `req.user = { userId, role, status }`. No network call. Throws 401
 * on a missing / invalid / expired token.
 */
export function authenticate(req: Request, _res: Response, next: NextFunction): void {
    const token = req.cookies?.[ACCESS_COOKIE];
    if (!token || typeof token !== "string") {
        return next(UnauthenticatedError);
    }

    try {
        const payload = jwt.verify(token, env.jwt.accessPublicKey, {
            algorithms: ["RS256"],
        }) as jwt.JwtPayload;

        const user: AuthUser = {
            userId: String(payload.sub ?? payload.userId ?? ""),
            role: String(payload.role ?? ""),
            status: String(payload.status ?? ""),
        };
        if (!user.userId || !user.role) {
            return next(InvalidTokenError);
        }
        req.user = user;
        next();
    } catch {
        next(InvalidTokenError);
    }
}
