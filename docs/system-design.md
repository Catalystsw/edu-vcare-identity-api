---
title: Identity & Access Service — System Design
owner: identity-team
service: identity-service
status: stable
diataxis: explanation
last_verified: 2026-07-28
tags: [system-design, architecture, router]
related: [overview, data-model, integration, sessions-tokens]
---

# Identity & Access Service — System Design

Service-level architecture, kept **focused**: this file is a **router**. The platform is two
services — **Identity** (this repo, the authentication authority) and **Care** (`../vcare-care-api`,
the clinical/marketplace domain). Identity owns accounts, roles, sessions, and account status, and
issues signed JWTs (short-lived access + rotating refresh) carrying `user_id, role, status`. Care
validates those tokens **locally** with the shared public key — no network call per request — and
calls Identity's `/internal/*` surface only for the few cross-service state changes it needs. Heavy
detail lives in the `architecture/` shards below; the HTTP surface is defined by
[`contracts/openapi.yaml`](../contracts/openapi.yaml), which is the source of truth.

## Architecture shards
| Shard | One-line purpose |
|---|---|
| [architecture/overview.md](./architecture/overview.md) | Role in the platform, boundaries, what it owns and what it never touches. |
| [architecture/data-model.md](./architecture/data-model.md) | The five owned tables — columns, types, constraints, indexes, FKs. |
| [architecture/api.md](./architecture/api.md) | Endpoint reference, mirroring the OpenAPI contract (contract wins). |
| [architecture/security.md](./architecture/security.md) | argon2id, cookie/token policy, RBAC + ownership, rate limits, secrets. |
| [architecture/sessions-tokens.md](./architecture/sessions-tokens.md) | Access vs rotating refresh, reuse detection, revoke-family, JWT claims. |
| [architecture/integration.md](./architecture/integration.md) | The service-token flow it issues + the three Care→Identity cases. |
| [architecture/capacity.md](./architecture/capacity.md) | Scale assumptions, request/storage sizing, the argon2 constraint. |
| [architecture/operations.md](./architecture/operations.md) | Bottlenecks → mitigations, the ECS + ALB topology, CI/CD, alerting. |
| [architecture/observability.md](./architecture/observability.md) | Structured logs, correlation-id propagation, health checks. |
| [architecture/future.md](./architecture/future.md) | Deferred work: Phase-2 AI service, events/AsyncAPI. |

## Implemented so far
All six modules are built and review-clean: **auth** (register / login / logout / GET+PATCH me),
**sessions** (`POST /auth/refresh` rotation + reuse-detection family revoke, `GET|DELETE /users/:id/sessions`),
**email-verification** (`POST /auth/verify-email`, `POST /auth/resend-verification`),
**password-management** (`POST /auth/{forgot,reset,change}-password`), **users** (`GET /users` cursor
list, `GET /users/:id` owner-or-admin, `PATCH /users/:id/status` admin), and **internal** — the
network-isolated S2S surface (`POST /internal/auth/token`, `GET /internal/users?ids=`,
`PATCH /internal/users/:id/status`). All five owned tables (`users`, `refresh_tokens`,
`email_verifications`, `password_resets`, `user_status_events`) are shipped.

The shared infra underpinning them: the RS256 access-token minter (`lib/auth/access-token.ts`,
`user_id/role/status` claims), the Redis-backed rate limiter (`lib/http/rate-limit.ts`), the
`withTransaction` helper (`lib/knex/transaction.ts`), constant-time secret comparison and token
hashing (`pkg/crypto/`), the shared `parse-id-param` (`lib/http/parse-id-param.ts`), and the
service-token exchange + `requireScope` guard (`lib/service-auth/`). Login and refresh are
deliberately exempt from idempotency ([ADR 0008](./adr/0008-idempotency-excludes-secret-minting-auth-flows.md)),
as is the `/internal/auth/token` mint. Module detail lives in each module's `spec.md`;
table/claim/rate-limit specifics stay in the shards above.

---
_Cross-service context (who calls us, Care's contract, data ownership) → the hub `../vcare-hub/INDEX.md`._
