import type {Request, Response, CookieOptions} from "express";
import {env} from "../config/env";

/** Shared cookie options: httpOnly, Secure (prod), SameSite=strict. */
function baseOptions(maxAgeMs: number): CookieOptions {
    return {
        httpOnly: true,
        secure: env.cookie.secure,
        sameSite: "strict",
        domain: env.cookie.domain,
        path: "/",
        maxAge: maxAgeMs,
    };
}

/** Set an httpOnly auth cookie. `maxAgeMs` comes from pkg/utils/time — never inline ms math. */
export function setAuthCookie(res: Response, name: string, value: string, maxAgeMs: number): void {
    res.cookie(name, value, baseOptions(maxAgeMs));
}

/** Clear an auth cookie (logout). */
export function clearAuthCookie(res: Response, name: string): void {
    res.clearCookie(name, {...baseOptions(0), maxAge: undefined});
}

/** Read a named cookie, returning "" (never undefined) when absent or non-string. */
export function getCookie(req: Request, name: string): string {
    const raw = req.cookies?.[name];
    return typeof raw === "string" ? raw : "";
}
