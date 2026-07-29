import {Router} from "express";
import {container} from "../../lib/di/container";
import {TOKENS} from "../../lib/di/tokens";
import {authenticate} from "../../lib/auth/authenticate";
import {restrictTo} from "../../lib/auth/restrict-to";
import {idempotency} from "../../lib/idempotency/idempotency";
import type {UsersController} from "./controller/users.controller";

/**
 * `users` router, mounted at `/` by src/routes.ts (it declares full sub-paths). Middleware
 * (spec §5.3):
 *
 * - `GET /users` — `authenticate` → `restrictTo('admin')`. Admin-only list; a read, no
 *   idempotency.
 * - `GET /users/:id` — `authenticate` ONLY; owner-or-admin is resolved in the service
 *   (never `restrictTo`, which is role-only and would block an owner reading their own row).
 * - `GET /users/search?id=` — the query-string counterpart to `GET /users/:id` (same
 *   `authenticate`-only + owner-or-admin authorization). Registered BEFORE `/users/:id`
 *   so the literal `/users/search` path is not swallowed by the `:id` param route.
 * - `PATCH /users/:id/status` — `authenticate` → `restrictTo('admin')` →
 *   `idempotency(strict)`. Admin-only, state-changing (§10); the body carries no secret so
 *   replaying the cached response is safe.
 *
 * The controller is resolved lazily from DI (a singleton) per the auth/sessions pattern.
 */
export const usersRoutes = Router();

const controller = (): UsersController => container.resolve<UsersController>(TOKENS.UsersController);

usersRoutes.get("/users", authenticate, restrictTo("admin"), (req, res, next) => controller().listUsers(req, res, next));

// Must be registered BEFORE "/users/:id" — otherwise Express's `:id` param would match
// the literal "search" segment first.
usersRoutes.get("/users/search", authenticate, (req, res, next) => controller().getByIdQuery(req, res, next));

usersRoutes.get("/users/:id", authenticate, (req, res, next) => controller().getById(req, res, next));

usersRoutes.patch(
    "/users/:id/status",
    authenticate,
    restrictTo("admin"),
    idempotency({strict: true}),
    (req, res, next) => controller().updateStatus(req, res, next),
);
