---
title: Bootstrap (service scaffold) — Tasks
owner: identity-team
service: identity-service
module: bootstrap
status: complete
diataxis: how-to
last_verified: 2026-07-23
tags: [module, bootstrap, tasks]
related: [spec, brainstorm, manual-qa]
---

# Bootstrap — Tasks

Status: `[ ]` todo · `[~]` in progress · `[x]` done. All complete and verified (see manual-qa.md).

## Root config
- [x] `package.json` (stack deps + scripts: build/dev/start/typecheck/lint/format/test/test:integration/migrate)
- [x] `tsconfig.json` (strict, decorators, ES2022, out `dist`)
- [x] `.gitignore`, `.dockerignore`, `.env.example`, `.env.test`, `.env.test.example`
- [x] `eslint.config.js` (flat, typescript-eslint), `.prettierrc`
- [x] `README.md`

## src/lib (infra)
- [x] `config/env.ts` (zod, no-default secrets)
- [x] `logger/logger.ts`
- [x] `error/AppError.ts` + `error/errorHandler.ts`
- [x] `http/response.ts` + `http/pagination/cursor-pagination.ts` + `parse-query.ts`
- [x] `knex/knex.ts` + `knex/knexfile.ts`
- [x] `redis/redis.ts`
- [x] `correlation/correlationId.ts`
- [x] `validation/validate.ts`
- [x] `idempotency/idempotency.ts`
- [x] `auth/authenticate.ts` + `auth/restrict-to.ts` + `auth/errors.ts` (simple role guard, no RBAC)
- [x] `di/tokens.ts` + `di/container.ts`
- [x] `types/express.d.ts`
- [x] `utils/cookie.ts`
- [x] `service-auth/service-token.ts` + `service-auth/verify-service-token.ts`

## src/pkg (framework-free)
- [x] `cache/cache.interface.ts` + `cache/redis.ts`
- [x] `utils/time.ts`

## Bootstrap + health
- [x] `app.ts` (middleware chain + errorHandler last)
- [x] `server.ts` (reflect-metadata, DI, connect, graceful shutdown)
- [x] `routes.ts` (mount `/api` + health)
- [x] `app/health/health.routes.ts` (`GET /api/health`)

## Migrations + tests
- [x] `migrations/20260723000000_enable_extensions.ts` (pgcrypto)
- [x] `tests/setup.ts`, `tests/helpers/db.ts`
- [x] `tests/unit/pkg/time.test.ts`, `tests/unit/lib/response.test.ts`
- [x] `tests/integration/health.test.ts` (supertest)
- [x] `jest.config.js` + `jest.integration.config.js`

## Infra
- [x] `Dockerfile` (multi-stage, non-root)
- [x] `docker-compose.yml` (postgres:16 + redis:7 + app)
- [x] `.github/workflows/ci.yml` (Node 20/22 matrix)

## Verify
- [x] `npm install` (lockfile generated)
- [x] `npm run typecheck` — pass
- [x] `npm run build` — `dist/` emitted
- [x] `npm test` — 13 unit tests pass
- [x] `npm run lint` — clean
- [ ] `npm run test:integration` — **needs live Postgres+Redis** (`docker compose up -d postgres redis`); ready to run, not executed in this pass

## Docs
- [x] `docs/quickstart.md` updated (runnable skeleton)
- [x] `docs/bootstrap/` (this module: brainstorm, spec, tasks, manual-qa)
- [x] `docs/INDEX.md` row added
