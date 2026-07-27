---
title: "ADR 0006: Identity deployment specifics"
owner: identity-team
service: identity-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, deployment, ecs, service-scope]
related: [operations, capacity, security]
---

# ADR 0006 — Identity deployment specifics

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** identity-team
- **Service-scope.** Identity **adopts the platform ECS + ALB convention** —
  [hub ADR 0006](../../../vcare-hub/adr/0006-platform-deployment-ecs-alb.md). This ADR records only what
  is **specific to Identity's** deployment.

## Context
The platform runs on ECS Fargate + ALB with per-service autoscaling and network-isolated `/internal/*`
(hub ADR 0006). Identity has choices that follow from **its** shape — a CPU-bound auth workload with
both a public and an internal surface.

## Decision (Identity-specific)
- **Two ALBs, because Identity serves both surfaces.** A **public** ALB for `/auth`, `/users`,
  `/api/health`; a separate **`scheme=internal`** ALB for `/internal/*`, security-group-locked to
  **care-service only** (`identity.vcare.internal`).
- **Autoscale on CPU** — argon2 is the truthful load signal, unlike a request-bound service.
- **PgBouncer** in front of RDS; reads (`/internal/users`, `/users` list) to the **read replica**.
- **Scheduled ECS task** prunes `refresh_tokens` and expired reset/verification rows (the growth risk,
  [operations.md](../architecture/operations.md)).
- **Shallow ALB liveness + deep `GET /api/health`** (Postgres + Redis) so a dependency blip doesn't
  deregister every task.

## Consequences
- ➕ `/internal` isolation is Identity's instance of the platform network guarantee.
- ➕ CPU autoscaling matches Identity's real (argon2) constraint.
- ➖ Two ALBs + PgBouncer are Identity-specific infra to run and monitor.

## Alternatives considered
- **Single ALB with path rules for `/internal`** — simpler, but puts the internal surface on the
  internet-facing LB, weakening isolation. Rejected in favor of a separate internal ALB.
