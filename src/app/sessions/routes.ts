import {Router} from "express";
import {container} from "../../lib/di/container";
import {TOKENS} from "../../lib/di/tokens";
import {authenticate} from "../../lib/auth/authenticate";
import {requireActive} from "../../lib/auth/require-active";
import {idempotency} from "../../lib/idempotency/idempotency";
import type {SessionsController} from "./controller/sessions.controller";

/**
 * `sessions` router, mounted at `/` by src/routes.ts (it declares full sub-paths so
 * all three session routes live in one file, alongside `authRoutes`). Middleware:
 *
 * - `POST /auth/refresh` — NO `authenticate` (it must succeed once the access token has
 *   expired; it validates the REFRESH cookie), NO `idempotency`, not rate-limited. It
 *   rotates the refresh token on every call, so caching its `Set-Cookie` would persist
 *   a raw token at rest (§7/§8/§14) — exempt per ADR 0008; reuse detection is its abuse
 *   control.
 * - `GET /users/:id/sessions` — `authenticate`; owner-or-admin resolved in the service.
 * - `DELETE /users/:id/sessions` — `authenticate` → `idempotency(strict)`; owner-or-admin
 *   resolved in the service.
 *
 * The controller is resolved lazily from DI (a singleton) per the auth router pattern.
 */
export const sessionRoutes = Router();

const controller = (): SessionsController => container.resolve<SessionsController>(TOKENS.SessionsController);

sessionRoutes.post("/auth/refresh", (req, res, next) => controller().refresh(req, res, next));

sessionRoutes.get("/users/:id/sessions", authenticate, (req, res, next) =>
    controller().listSessions(req, res, next),
);

sessionRoutes.delete(
    "/users/:id/sessions",
    authenticate,
    requireActive,
    idempotency({strict: true}),
    (req, res, next) => controller().revokeSessions(req, res, next),
);
