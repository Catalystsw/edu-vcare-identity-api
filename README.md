# vcare-identity-api

> [!IMPORTANT]
> **Educational project — not for production or commercial use.** This repository is teaching and
> demo material for Catalyst's *AI for Backend* course. It has not been fully audited and comes with
> no warranty. See [DISCLAIMER.md](./DISCLAIMER.md) and the [license](./LICENSE.md)
> (PolyForm Noncommercial 1.0.0).

Identity & Access Service for the Virtual Care Platform. See [`docs/INDEX.md`](./docs/INDEX.md) for the
full documentation and [`CLAUDE.md`](./CLAUDE.md) for the engineering rules.

## Stack
Node.js + TypeScript (strict) · Express v5 · Knex + Postgres · ioredis · tsyringe · argon2id · JWT
(RS256, rotating refresh). Structured-JSON logging, cursor pagination, Redis-backed idempotency, one
error envelope, correlation-id propagation.

## Run locally
```bash
cp .env.example .env            # fill in secrets (see comments for RS256 key generation)
docker compose up -d postgres redis
npm install
npm run migrate                 # apply migrations
npm run dev                     # start with reload  →  http://localhost:3000/api/health
```

## Test
```bash
npm test                        # unit tests (no DB/Redis needed)
docker compose up -d postgres redis
npm run test:integration        # real HTTP + real DB/Redis
```

## Scripts
`build` · `dev` · `start` · `typecheck` · `lint` · `format` · `test` · `test:integration` · `migrate` ·
`migrate:make`.

## Layout
```
src/
  app/<module>/     bounded contexts (controller/service/repository/entity/dto/routes)
  lib/              app-aware infra (config, di, knex, redis, logger, error, http, idempotency,
                    correlation, validation, auth, service-auth)
  pkg/              framework-free utilities (cache, time)
  migrations/       raw-SQL knex migrations
  app.ts server.ts routes.ts
tests/              unit/ + integration/
```
