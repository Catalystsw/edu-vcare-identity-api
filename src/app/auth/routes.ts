import {Router} from "express";
import type {Request} from "express";
import {container} from "../../lib/di/container";
import {TOKENS} from "../../lib/di/tokens";
import {authenticate} from "../../lib/auth/authenticate";
import {requireActive} from "../../lib/auth/require-active";
import {idempotency} from "../../lib/idempotency/idempotency";
import {rateLimit} from "../../lib/http/rate-limit";
import {toMs} from "../../pkg/utils/time";
import type {AuthController} from "./controller/auth.controller";

/**
 * `auth` router, mounted at `/auth` by src/routes.ts. Middleware order per §3:
 * on `register`, idempotency(strict) → rateLimit — idempotency runs FIRST so a cached
 * retry short-circuits before it consumes rate-limit budget (a legitimate retry of one
 * logical registration must not burn the limit).
 *
 * `login` is deliberately NOT idempotent: it mints a FRESH session (new refresh-token
 * family) on every call, so (a) replaying a cached body would omit the auth cookies and
 * silently un-authenticate the client, and (b) caching the cookies would persist the raw
 * refresh token in Redis at rest (§7/§8/§14). A genuine login retry simply mints a new
 * session — safe — and rate-limiting (not idempotency) guards abuse here. `logout`
 * stays idempotent (it stores no secret and clears cookies via expiry).
 * authenticate guards the session-bound routes. The controller is resolved from DI.
 */
export const authRoutes = Router();

// Resolve lazily (registerContainer has always run by first request) — the
// controller is a DI singleton, so this returns the same instance every call.
const controller = (): AuthController => container.resolve<AuthController>(TOKENS.AuthController);

/** Rate-limit buckets (spec §9.4). */
const byIp = (req: Request): string => req.ip ?? "unknown";
const byIpAndEmail = (req: Request): string => {
    const email = typeof req.body?.email === "string" ? req.body.email.toLowerCase() : "";
    return `${req.ip ?? "unknown"}:${email}`;
};

/**
 * Per-IP caps layered under the fine-grained per-IP+email limiters to stop password
 * spraying (A07): a single IP rotating through many emails would never trip a
 * per-IP+email bucket, so a coarser per-IP ceiling backstops it. Values chosen to be
 * comfortably above one human's legitimate rate but well below a spray.
 */
const LOGIN_PER_IP_MAX = 30; // per LOGIN_WINDOW
const LOGIN_WINDOW = "15m";

authRoutes.post(
    "/register",
    idempotency({strict: true}),
    rateLimit("register", {windowMs: toMs("1h"), max: 5, keyBy: byIp}),
    (req, res, next) => controller().register(req, res, next),
);

authRoutes.post(
    "/login",
    // Coarse per-IP cap first (password-spraying backstop), then the fine per-IP+email
    // credential limiter. The credential limiter fails CLOSED: a Redis outage must not
    // expose login to unthrottled credential attempts (A04/A07).
    rateLimit("login-ip", {windowMs: toMs(LOGIN_WINDOW), max: LOGIN_PER_IP_MAX, keyBy: byIp}),
    rateLimit("login", {windowMs: toMs(LOGIN_WINDOW), max: 10, keyBy: byIpAndEmail, failClosed: true}),
    (req, res, next) => controller().login(req, res, next),
);

authRoutes.post(
    "/logout",
    authenticate,
    requireActive,
    idempotency({strict: true}),
    (req, res, next) => controller().logout(req, res, next),
);

authRoutes.get("/me", authenticate, (req, res, next) => controller().getMe(req, res, next));

authRoutes.patch(
    "/me",
    authenticate,
    requireActive,
    idempotency({strict: true}),
    (req, res, next) => controller().updateMe(req, res, next),
);
