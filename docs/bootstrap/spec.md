---
title: Bootstrap (service scaffold) — Spec
owner: identity-team
service: identity-service
module: bootstrap
status: implemented
diataxis: reference
last_verified: 2026-07-23
tags: [module, bootstrap, scaffold, spec]
related: [brainstorm, tasks, manual-qa]
---

# Bootstrap — Spec

The infrastructure/skeleton for the Identity service. No business logic; every item is cross-cutting
and reused by future modules.

## Conventions (binding — CLAUDE.md)
TypeScript strict · Express v5 · Knex + pg (query builder/raw SQL only, no ORM) · ioredis · tsyringe DI
with `Symbol.for()` tokens · class-validator DTOs + zod for env only · custom structured-JSON Logger ·
cursor pagination · Redis-backed idempotency · one error envelope · correlation-id propagation ·
argon2id (dependency; no hashing module here) · secrets zod-validated with no defaults.

## Component inventory (as-built)
### `src/lib/` (app-aware infra; may import pkg + env)
| File | Responsibility |
|---|---|
| `config/env.ts` | zod-validated env → typed `env` object; secrets have no defaults; PEM `\n` un-escaping. |
| `logger/logger.ts` | structured-JSON `Logger` singleton (`info/warn/error/debug`); no PII/secrets. |
| `error/AppError.ts` | `AppError(message, statusCode, code?, isOperational?)` — `code` defaults to message. |
| `error/errorHandler.ts` | terminal middleware → the one envelope `{success:false,error:{code,message,correlationId}}`; logs stack; hides non-operational detail. |
| `http/response.ts` | `sendSuccess`, `sendPaginated` — the success envelope. |
| `http/pagination/cursor-pagination.ts` | `applyCursorPagination` (fetch limit+1) + `buildPaginationResult` (nextCursor/hasMore/count). |
| `http/pagination/parse-query.ts` | `parsePaginationQuery` — cursor/limit(≤100)/sortBy(whitelisted)/sortOrder. |
| `knex/knex.ts` + `knexfile.ts` | shared `db` + `pingDB`; pg config, migrations dir resolved for tsx & compiled. |
| `redis/redis.ts` | shared ioredis client (lazyConnect) + `pingRedis`; error logging. |
| `correlation/correlationId.ts` | assigns `req.correlationId` (inbound header or uuid), echoes `X-CorrelationId`. |
| `validation/validate.ts` | `validateBody(Dto, body)` → class-validator; throws `AppError(400,"ValidationError")`. |
| `idempotency/idempotency.ts` | `idempotency({strict})` — 24h Redis cache of a completed response; degrades gracefully. |
| `auth/authenticate.ts` | verify `access_token` cookie (RS256 public key) → `req.user={userId,role,status}`. |
| `auth/restrict-to.ts` | `restrictTo(...roles)` — deny-by-default role allow-list. **No dynamic RBAC.** |
| `auth/errors.ts` | stable auth `AppError` instances. |
| `di/tokens.ts` + `di/container.ts` | `Symbol.for()` tokens; `registerContainer()` wires Logger/Db/Redis/Cache. |
| `types/express.d.ts` | augments `Request` with `correlationId`, `user`, `service`. |
| `utils/cookie.ts` | httpOnly/Secure/SameSite cookie set + clear (maxAge from pkg/time). |
| `service-auth/service-token.ts` | issue + verify short-lived scoped RS256 **service** token (separate key). |
| `service-auth/verify-service-token.ts` | `requireServiceToken` — `/internal/*` guard: service token only, rejects user tokens. |

### `src/pkg/` (framework-free; no app/lib/env imports)
| File | Responsibility |
|---|---|
| `cache/cache.interface.ts` | `CacheProvider` interface. |
| `cache/redis.ts` | `RedisCache` (ioredis injected via constructor). |
| `utils/time.ts` | `toMs`, `addTime`, `nowSec`, `isPast` — all duration math lives here. |

### Bootstrap + health
`src/app.ts` (helmet, cors, cookie-parser, json, correlationId, `/api` routes, errorHandler LAST) ·
`src/server.ts` (`reflect-metadata` first, DI register, connect redis + verify DB, listen, graceful
shutdown) · `src/routes.ts` (mounts health; placeholder for module routers) ·
`src/app/health/health.routes.ts` (`GET /api/health` → DB+Redis, 200/503).

### Migrations, tests, infra
`src/migrations/<ts>_enable_extensions.ts` (raw SQL `pgcrypto`) · `tests/setup.ts` (loads `.env.test`,
no infra mocks) · `tests/helpers/db.ts` · `tests/unit/*` · `tests/integration/health.test.ts` ·
`jest.config.js` (unit) + `jest.integration.config.js` · `Dockerfile` (multi-stage, non-root) ·
`docker-compose.yml` (pg16 + redis7 + app) · `.github/workflows/ci.yml` (Node 20/22: ci→typecheck→lint→
test→build) · `eslint.config.js` + `.prettierrc` · `README.md`.

## Env schema (identity)
`NODE_ENV`, `PORT`, `DATABASE_URL`*, `REDIS_URL`*, `JWT_ACCESS_PRIVATE_KEY`*, `JWT_ACCESS_PUBLIC_KEY`*,
`JWT_ACCESS_TTL`, `REFRESH_TTL_DAYS`, `ARGON2_MEMORY_KIB`*, `ARGON2_TIME_COST`*, `ARGON2_PARALLELISM`*,
`SERVICE_JWT_PRIVATE_KEY`*, `SERVICE_JWT_PUBLIC_KEY`*, `SERVICE_TOKEN_TTL`, `SERVICE_CLIENT_ID`*,
`SERVICE_CLIENT_SECRET`*, `COOKIE_SECURE`, `COOKIE_DOMAIN`, `CORS_ORIGINS`. (`*` = no default.)

## Acceptance criteria
- `npm run typecheck` passes; `npm run build` emits `dist/`; `npm test` (unit) green; `npm run lint` clean.
- `GET /api/health` returns 200 `{status:"ok"}` with Postgres+Redis up, else 503 naming the down dep.
- Migrations apply (`pgcrypto` enabled). No business modules present. No dynamic RBAC anywhere.

## As-built notes
Matches this spec. `authenticate` reads `sub` (falls back to `userId`) from the JWT. `idempotency`
overrides `res.json` to cache 2xx responses only. Integration test requires a live DB/Redis
(`docker compose up -d postgres redis`).
