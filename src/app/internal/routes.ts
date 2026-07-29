import {Router} from "express";
import type {Request} from "express";
import {container} from "../../lib/di/container";
import {TOKENS} from "../../lib/di/tokens";
import {requireServiceToken} from "../../lib/service-auth/verify-service-token";
import {requireScope} from "../../lib/service-auth/require-scope";
import {idempotency} from "../../lib/idempotency/idempotency";
import {rateLimit} from "../../lib/http/rate-limit";
import {toMs} from "../../pkg/utils/time";
import {InternalScope} from "./enums";
import type {InternalAuthController} from "./controller/internal-auth.controller";
import type {InternalUsersController} from "./controller/internal-users.controller";

/**
 * `internal` router, mounted at `/internal` by src/routes.ts — the network-isolated
 * service-to-service surface (spec §5.3, §14). Middleware:
 *
 * - `POST /internal/auth/token` — `rateLimit` ONLY. It IS the credential exchange, so it
 *   carries no service token yet (no `requireServiceToken`); it is guarded by rate limiting
 *   + network isolation. NO idempotency — token minting must mint a fresh token each call
 *   (secret-minting flow, ADR 0008).
 * - `GET /internal/users` — `requireServiceToken` → `requireScope(read)`. A read; no
 *   idempotency. A user token → 401; a token without the read scope → 403.
 * - `PATCH /internal/users/:id/status` — `requireServiceToken` → `requireScope(write)` →
 *   `idempotency(strict)`. State-changing; the body carries no secret so replaying the
 *   cached response is safe (supports Care's retry+backoff on Cases 1 & 3).
 *
 * Controllers resolve lazily from DI (singletons), matching the auth/sessions pattern.
 */
export const internalRoutes = Router();

const byIp = (req: Request): string => req.ip ?? "unknown";

const authController = (): InternalAuthController =>
    container.resolve<InternalAuthController>(TOKENS.InternalAuthController);
const usersController = (): InternalUsersController =>
    container.resolve<InternalUsersController>(TOKENS.InternalUsersController);

internalRoutes.post(
    "/auth/token",
    // failClosed: the token exchange verifies a client secret — a Redis outage must not
    // expose it to unthrottled credential attempts (A04/A07).
    rateLimit("service-token", {windowMs: toMs("1m"), max: 30, keyBy: byIp, failClosed: true}),
    (req, res, next) => authController().issueToken(req, res, next),
);

internalRoutes.get(
    "/users",
    requireServiceToken,
    requireScope(InternalScope.UsersRead),
    (req, res, next) => usersController().getByIds(req, res, next),
);

internalRoutes.patch(
    "/users/:id/status",
    requireServiceToken,
    requireScope(InternalScope.UsersWrite),
    idempotency({strict: true}),
    (req, res, next) => usersController().updateStatus(req, res, next),
);
