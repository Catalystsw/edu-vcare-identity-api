---
title: Identity & Access Service — Docs Index
owner: identity-team
service: identity-service
status: stable
last_verified: 2026-07-28
tags: [index, router, identity]
related: [service-card, system-design]
---

# Identity & Access Service — Docs Index

**Read this first.** Router for the service's docs. Load only what you need. The **Lens** column is
the Diátaxis type (a lens over our existing docs — we do not keep a separate tutorial/how-to/…
folder tree).

## Service-level
| Doc | Read it when you need to… | Lens |
|---|---|---|
| [service-card.md](./service-card.md) | 30-second summary (owner, deps, endpoints, data) — synced to hub | — |
| [system-design.md](./system-design.md) | see how the service is shaped and route into the architecture shards | explanation |
| [quickstart.md](./quickstart.md) | run it locally and make a first authenticated request | tutorial |
| [runbook.md](./runbook.md) | on-call: run it, rotate keys, investigate a session | how-to |
| [adr/](./adr/) | understand why a design decision was made | explanation |

## Architecture (shards — one doc = one job)
| Doc | Read it when you need to… | Lens |
|---|---|---|
| [architecture/overview.md](./architecture/overview.md) | see this service's role, boundaries, and what it owns vs never touches | explanation |
| [architecture/data-model.md](./architecture/data-model.md) | look up the tables, columns, constraints, and indexes | reference |
| [architecture/api.md](./architecture/api.md) | scan the endpoint surface (derives from the contract) | reference |
| [architecture/security.md](./architecture/security.md) | understand hashing, cookies, RBAC + ownership, secrets, rate limits | explanation |
| [architecture/sessions-tokens.md](./architecture/sessions-tokens.md) | understand access vs rotating refresh, reuse detection, revoke-family | explanation |
| [architecture/integration.md](./architecture/integration.md) | understand the S2S token flow and the three Care→Identity cases | explanation |
| [architecture/capacity.md](./architecture/capacity.md) | see scale assumptions, sizing, and why argon2 is the constraint | explanation |
| [architecture/operations.md](./architecture/operations.md) | understand bottlenecks, the ECS + ALB deployment, CI/CD, alerting | explanation |
| [architecture/observability.md](./architecture/observability.md) | understand logs, correlation-id propagation, health checks | explanation |
| [architecture/future.md](./architecture/future.md) | see what is deferred (Phase-2 AI, events) and why | explanation |

## Per-module workflow (`docs/<module>/`)
The per-module dev + review loop (`/brainstorm → /construct-spec → /develop → /write-tests →
/manual-qa → /review-code → /update-docs`) writes `docs/<module>/{brainstorm,spec,tasks,manual-qa}.md`
and `docs/<module>/reviews/`.

| Module | Read it when you need to… | Status |
|---|---|---|
| [bootstrap/](./bootstrap/) | understand the app skeleton + cross-cutting infra (lib/pkg, server, health, docker, CI, tests) | implemented |
| [auth/](./auth/) | register / login / logout / me — the foundation module (ships `users` + `refresh_tokens` + `email_verifications`; minimal session + email-verification seams; see [ADR 0008](./adr/0008-idempotency-excludes-secret-minting-auth-flows.md)) | implemented (integration + manual-QA infra-pending) |
| [sessions/](./sessions/) | refresh-token rotation, reuse detection → family revoke, session list/revoke-all, and the `revokeAllForUser` seam | implemented (integration + manual-QA infra-pending) |
| [email-verification/](./email-verification/) | verify a mailbox (`POST /auth/verify-email`) and re-issue a token (`POST /auth/resend-verification`); consumes the `email_verifications` table the `auth` seam issues into | implemented (integration + manual-QA infra-pending) |
| [password-management/](./password-management/) | forgot / reset / change password (`POST /auth/{forgot,reset,change}-password`); ships the `password_resets` table, a shared `PasswordService`, and the `revokeAllExcept` / `setPasswordHash` seams (US2) | implemented (integration + manual-QA infra-pending) |
| [users/](./users/) | admin account administration — `GET /users` (list, cursor-paginated), `GET /users/:id` (admin-or-owner), `PATCH /users/:id/status` (admin); ships the `user_status_events` audit table and the shared `UserStatusService.changeStatus` seam reused by the `/internal` module (US2) | implemented (integration + manual-QA infra-pending) |
| [internal/](./internal/) | the network-isolated `/internal/*` S2S surface — `POST /internal/auth/token` (client-credentials exchange), `GET /internal/users?ids=` (batch hydrate, Case 2), `PATCH /internal/users/:id/status` (Cases 1 & 3); adds `requireScope` + `userRepository.findByIds`, reuses `UserStatusService.changeStatus` (US2) | implemented (integration + manual-QA infra-pending) |

Domain modules appear here as they are built.

## Contracts (source of truth — prose above derives from these)
| Contract | Defines |
|---|---|
| [contracts/openapi.yaml](../contracts/openapi.yaml) | the HTTP API (public `/auth`, `/users` + `/internal/*`) |

---
_Cross-service questions (who calls us, Care's contract, platform data ownership) → the hub:
`../vcare-hub/INDEX.md`. Don't clone another service just to read it._
