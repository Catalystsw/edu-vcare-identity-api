---
title: Identity & Access Service — Service Card
owner: identity-team
service: identity-service
status: stable
last_verified: 2026-07-28
tags: [service-card, catalog]
related: [index, runbook, integration]
sync_to_hub: catalog/identity-service.card.md
---

# Service Card — identity-service

> This is the **cross-cutting summary** that the hub's CI syncs into
> `../vcare-hub/catalog/identity-service.card.md`. Keep it short and current; it is what
> other teams (and agents) read to understand this service without cloning it.

| Field | Value |
|---|---|
| **Name** | identity-service |
| **Repo** | `vcare-identity-api` |
| **Owner** | identity-team |
| **Status** | active |
| **Tier** | 1 (sync, critical path) |
| **Runtime** | Node.js + TypeScript, Express v5; deployed on AWS ECS Fargate behind an ALB (autoscaled on CPU) |
| **Datastore** | PostgreSQL Multi-AZ (own schema) + read replica, Redis (sessions / idempotency) |
| **Scale target** | ~250k users / ~30k DAU / ~300 logins-min peak — CPU-bound on argon2 (see [architecture/capacity.md](./architecture/capacity.md)) |

## Responsibilities
Owns **who someone is and whether they may act**: accounts, authentication, roles, sessions, email
verification, password management, and account status. Issues the signed JWTs (short-lived access +
rotating refresh) that other services validate **locally** with the shared public key. Is the
**issuer** for service-to-service tokens and owns the `/internal/users` surface.

## Data owned
`users`, `refresh_tokens`, `email_verifications`, `password_resets`, `user_status_events`. See
[architecture/data-model.md](./architecture/data-model.md). Never stores clinical or marketplace data.
_All five tables shipped (2026-07-28): the six modules — auth, sessions, email-verification,
password-management, users, internal — are implemented and review-clean._

## Endpoints (live)
Public `/auth`: `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`,
`PATCH /auth/me`, `POST /auth/refresh`, `POST /auth/verify-email`, `POST /auth/resend-verification`,
`POST /auth/forgot-password`, `POST /auth/reset-password`, `POST /auth/change-password`.
Account administration: `GET /users`, `GET /users/:id`, `PATCH /users/:id/status`,
`GET /users/:id/sessions`, `DELETE /users/:id/sessions`.
Service-to-service `/internal/*` (network-isolated): `POST /internal/auth/token`,
`GET /internal/users?ids=`, `PATCH /internal/users/:id/status`.
Operational: `GET /api/health`.
Full surface (schemas, status/error codes) in [`contracts/openapi.yaml`](../contracts/openapi.yaml).

## Depends on
| Kind | Source | For |
|---|---|---|
| — | — | No inbound data dependency; Identity is the platform's authentication authority. |

> **Note:** Care (`../vcare-care-api`) **calls** Identity's `/internal/*` surface (verification unlock,
> batch user hydration, suspension) and validates Identity-issued JWTs locally with the shared public
> key — no per-request network call. See [architecture/integration.md](./architecture/integration.md).

## Emits
| Event | When |
|---|---|
| — | None in MVP. Events (e.g. `user.suspended`, `user.verified`) are **future** — see [architecture/future.md](./architecture/future.md). |

## Contracts
- HTTP: [`contracts/openapi.yaml`](../contracts/openapi.yaml)

## Key links
- Docs index: [docs/INDEX.md](./INDEX.md)
- Runbook: [docs/runbook.md](./runbook.md)
