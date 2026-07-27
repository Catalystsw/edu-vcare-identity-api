---
title: Architecture — Operations & Bottlenecks (Identity-specific)
owner: identity-team
service: identity-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, operations, bottlenecks, ecs]
related: [capacity, observability, security, runbook]
---

# Architecture — Operations & Bottlenecks (Identity-specific)

**Identity's** scaling bottlenecks and the parts of its deployment that are specific to this service.
The **platform deployment conventions** it inherits — ECS Fargate + ALB runtime, VPC, the public/internal
ALB isolation pattern, RDS Multi-AZ + replica, ElastiCache, Secrets Manager, CI/CD, environments — live
at platform altitude in [`../vcare-hub/architecture/deployment.md`](../../../vcare-hub/architecture/deployment.md).
This page does not repeat them; it records what is Identity-specific and links up.

## Expected bottlenecks → mitigations (Identity)
| # | Bottleneck | Why it bites | Mitigation |
|---|---|---|---|
| 1 | **argon2 CPU/memory** (dominant) | Each hash holds ~64 MB + ~100–250 ms CPU; credential-stuffing multiplies attempts. | Tune `ARGON2_*` to a target latency; **cap hashing concurrency** (semaphore) to protect task memory; **CPU-based** ECS autoscale; hard **rate-limits + ALB WAF** on login/register. |
| 2 | **`refresh_tokens` unbounded growth** | Rotation writes a row per refresh (~288k/day) → index bloat, slow `/auth/refresh`, heavy vacuum. | **Scheduled pruning task** (EventBridge → ECS one-off) deletes expired/revoked rows past a 7-day grace; partial indexes; steady state ~2M rows. |
| 3 | **DB connection exhaustion under autoscale** | tasks × per-task pool can exceed Postgres `max_connections`. | Small per-task `knex` pool; **PgBouncer** in front of RDS; cap max ECS task count; route reads (`/internal/users`, `/users` list) to the **read replica**. |
| 4 | **Redis SPOF** (rate-limit / idempotency / service-token cache) | A dependency for abuse controls. | ElastiCache Multi-AZ + failover; **degrade gracefully** on loss (CLAUDE.md §11). |
| 5 | **`/internal` N+1 / abuse** | An un-batched or unbounded hydration call hammers the DB. | Enforced single `IN` query, **100-id cap**, served from the replica, short-TTL cached on Care's side (Case 2). |
| 6 | **Single-region availability** | Identity is the auth anchor; a hard outage blocks new logins/refresh. | RDS Multi-AZ, ECS ≥2 AZs. Outage **degrades gracefully**: Care validates existing JWTs locally for up to the access-token TTL — only *new* tokens are blocked. Multi-region deferred. |

## What is Identity-specific about its deployment
- **Two ALBs, because Identity has both surfaces.** The **public** ALB serves `/auth`, `/users`,
  `/api/health`; a separate **`scheme=internal`** ALB serves `/internal/*`, security-group-locked to
  **care-service only** (`identity.vcare.internal`). This is Identity's instance of the platform's
  network-isolation pattern ([hub deployment](../../../vcare-hub/architecture/deployment.md)).
- **Autoscaling signal is CPU** (argon2), not request count — this differs from Care and is the whole
  reason CPU tracking is correct here ([capacity.md](./capacity.md)).
- **Scheduled ECS task** prunes `refresh_tokens` (bottleneck #2) and expired reset/verification rows.
- **Deep health** (`GET /api/health`) verifies Postgres **and** Redis; the ALB uses a shallow liveness so
  a dependency blip doesn't deregister every task. Signal plumbing: [observability.md](./observability.md).

## Alerting (what pages a human)
- **Case 3 internal-status failures** (suspension must-not-degrade) — retry-to-success + **page**.
- **argon2 saturation** (sustained CPU / hashing-semaphore queue depth) — scale event / attack.
- **DB connection saturation** (PgBouncer near limit) — pool/scaling misconfiguration.
- **Refresh reuse-detection spikes** — token-theft signal.
