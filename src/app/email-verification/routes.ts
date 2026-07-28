import {Router} from "express";
import type {Request} from "express";
import {container} from "../../lib/di/container";
import {TOKENS} from "../../lib/di/tokens";
import {idempotency} from "../../lib/idempotency/idempotency";
import {rateLimit} from "../../lib/http/rate-limit";
import {toMs} from "../../pkg/utils/time";
import type {EmailVerificationController} from "./controller/email-verification.controller";

/**
 * `email-verification` router, mounted at `/auth` by src/routes.ts (alongside authRoutes).
 * Both endpoints are state-changing POSTs behind `idempotency({strict:true})` — a missing
 * `Idempotency-Key` is a 400 (§10); their responses are secret-free so caching/replay is
 * safe (contrast the cookie-minting login/refresh flows, ADR 0008).
 *
 * - `POST /verify-email` — idempotency(strict) only. NOT rate-limited: 256-bit token
 *   entropy makes brute force infeasible (spec §3.1).
 * - `POST /resend-verification` — idempotency(strict) → rateLimit (5/hr per IP+email).
 *   Idempotency runs FIRST so a cached retry short-circuits before consuming rate-limit
 *   budget (matches the auth/register precedent).
 *
 * The controller is resolved lazily from DI (a singleton), per the auth router pattern.
 */
export const emailVerificationRoutes = Router();

const controller = (): EmailVerificationController =>
    container.resolve<EmailVerificationController>(TOKENS.EmailVerificationController);

/** Rate-limit bucket: IP + lower-cased email (reuses the reset/forgot key helper shape, spec §3.2). */
const byIp = (req: Request): string => req.ip ?? "unknown";
const byIpAndEmail = (req: Request): string => {
    const email = typeof req.body?.email === "string" ? req.body.email.toLowerCase() : "";
    return `${req.ip ?? "unknown"}:${email}`;
};

/**
 * Coarse per-IP cap layered under the per-IP+email limiter: a single IP rotating through
 * many emails would never trip the per-IP+email bucket, so a per-IP ceiling backstops
 * enumeration/abuse of the resend surface (A07).
 */
const RESEND_PER_IP_MAX = 20; // per hour

emailVerificationRoutes.post(
    "/verify-email",
    idempotency({strict: true}),
    (req, res, next) => controller().verifyEmail(req, res, next),
);

emailVerificationRoutes.post(
    "/resend-verification",
    idempotency({strict: true}),
    rateLimit("resend-verification-ip", {windowMs: toMs("1h"), max: RESEND_PER_IP_MAX, keyBy: byIp}),
    rateLimit("resend-verification", {windowMs: toMs("1h"), max: 5, keyBy: byIpAndEmail}),
    (req, res, next) => controller().resendVerification(req, res, next),
);
