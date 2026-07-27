---
title: Identity & Access Service — System Design
owner: identity-team
service: identity-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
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

---
_Cross-service context (who calls us, Care's contract, data ownership) → the hub `../vcare-hub/INDEX.md`._
