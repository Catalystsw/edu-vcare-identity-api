import {Router} from "express";
import type {Request} from "express";
import {container} from "../../lib/di/container";
import {TOKENS} from "../../lib/di/tokens";
import {authenticate} from "../../lib/auth/authenticate";
import {requireActive} from "../../lib/auth/require-active";
import {idempotency} from "../../lib/idempotency/idempotency";
import {rateLimit} from "../../lib/http/rate-limit";
import {toMs} from "../../pkg/utils/time";
import type {PasswordManagementController} from "./controller/password-management.controller";

/**
 * `password-management` router, mounted at `/auth` by src/routes.ts (alongside authRoutes).
 * All three endpoints are state-changing POSTs behind `idempotency({strict:true})` — a
 * missing `Idempotency-Key` is a 400 (§10); their responses are secret-free (`{message:"ok"}`)
 * so caching/replay is safe (contrast the cookie-minting login/refresh flows, ADR 0008).
 *
 * - `POST /forgot-password` — idempotency(strict) → rateLimit (5/hr per IP+email).
 * - `POST /reset-password`  — idempotency(strict) → rateLimit (10/hr per IP). The body
 *   carries a token, not an email, so IP is the bucket.
 * - `POST /change-password` — authenticate → idempotency(strict). NOT rate-limited (the
 *   caller is already authenticated; the contract lists no 429).
 *
 * Idempotency runs before rateLimit so a cached retry short-circuits before consuming
 * rate-limit budget (matches the auth/register precedent). The controller is resolved
 * lazily from DI (a singleton), per the auth router pattern.
 */
export const passwordManagementRoutes = Router();

const controller = (): PasswordManagementController =>
    container.resolve<PasswordManagementController>(TOKENS.PasswordManagementController);

/** Rate-limit buckets (spec §3.1/§3.2), mirroring the auth/email-verification key helpers. */
const byIp = (req: Request): string => req.ip ?? "unknown";
const byIpAndEmail = (req: Request): string => {
    const email = typeof req.body?.email === "string" ? req.body.email.toLowerCase() : "";
    return `${req.ip ?? "unknown"}:${email}`;
};

/**
 * Coarse per-IP cap layered under the per-IP+email limiter: a single IP rotating through
 * many emails would never trip the per-IP+email bucket, so a per-IP ceiling backstops
 * enumeration/spraying of the reset surface (A07).
 */
const FORGOT_PER_IP_MAX = 20; // per hour

passwordManagementRoutes.post(
    "/forgot-password",
    idempotency({strict: true}),
    rateLimit("forgot-password-ip", {windowMs: toMs("1h"), max: FORGOT_PER_IP_MAX, keyBy: byIp}),
    rateLimit("forgot-password", {windowMs: toMs("1h"), max: 5, keyBy: byIpAndEmail}),
    (req, res, next) => controller().forgotPassword(req, res, next),
);

passwordManagementRoutes.post(
    "/reset-password",
    idempotency({strict: true}),
    rateLimit("reset-password", {windowMs: toMs("1h"), max: 10, keyBy: byIp}),
    (req, res, next) => controller().resetPassword(req, res, next),
);

passwordManagementRoutes.post(
    "/change-password",
    authenticate,
    requireActive,
    idempotency({strict: true}),
    (req, res, next) => controller().changePassword(req, res, next),
);
