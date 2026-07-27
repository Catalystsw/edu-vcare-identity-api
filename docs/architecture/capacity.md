---
title: Architecture — Capacity (Identity-specific)
owner: identity-team
service: identity-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, capacity, scale, sizing]
related: [operations, sessions-tokens, data-model]
---

# Architecture — Capacity (Identity-specific)

**Identity's slice** of the platform capacity model. The **platform scale tier**, shared-infra sizing
convention, and cross-service comparison live at platform altitude in the hub —
[`../vcare-hub/architecture/capacity.md`](../../../vcare-hub/architecture/capacity.md); the NFR/SLO
targets are in [`../vcare-hub/architecture/nfr-slo.md`](../../../vcare-hub/architecture/nfr-slo.md). This
page covers only what is specific to Identity. **The headline: Identity is CPU-bound on argon2, not
QPS-bound.**

## Identity's load (within the ~250k / ~30k DAU platform tier)
| Path | Est. peak | Cost profile |
|---|---|---|
| `POST /auth/login` | ~5 rps (~300/min) | **argon2 verify** — the dominant cost |
| `POST /auth/register` | bursty, low sustained | **argon2 hash** + email (async, off-path) |
| `POST /auth/refresh` | ~3–5 rps | one small write-transaction (revoke + insert), `token_hash` lookup |
| `GET /auth/me` + profile reads | ~10–20 rps | cheap indexed reads |
| `GET /internal/users?ids=` | ~5–20 rps | batched `IN` query → **read replica** |
| `PATCH /internal/users/:id/status` | a few/hour | rare; transactional |
| **Aggregate** | **~30–50 rps steady; design headroom ~100 rps** | the constraint is CPU, not throughput |

Peak concurrent sessions ~2,000–3,000 (drives refresh rate and `refresh_tokens` growth).

## The argon2 budget (Identity's real constraint)
Each argon2id operation at the target params (~64 MB, ~100–250 ms) holds meaningful CPU **and** RAM for
its duration. At ~5 logins/sec that is ~1–2 cores plus a bounded memory working set **just for
hashing** — and a credential-stuffing burst can multiply login attempts 10×. This shapes the deployment
([operations.md](./operations.md)): autoscale on **CPU**, **cap hashing concurrency**, and hard
**rate-limit + WAF** the argon2 endpoints.

## Storage
| Table | Steady rows | Approx. size | Note |
|---|---|---|---|
| `users` | ~250k | < 500 MB incl. indexes | Trivial; no partitioning at this tier. |
| `refresh_tokens` | ~2M **with pruning** (unbounded without) | ~400 MB pruned | **The growth risk** — see below. |
| `user_status_events` | slow-growing append-only | small | One row per status transition (rare). |
| `password_resets`, `email_verifications` | small, single-use | trivial | Prune consumed/expired rows. |

### Why `refresh_tokens` is the storage risk
Rotation writes a **new row per refresh** and revokes the old one (the family-tracking mechanism —
[sessions-tokens.md](./sessions-tokens.md)). At ~2,000–3,000 concurrent sessions refreshing every
~15 min, that is on the order of **~288k rows/day generated**. Left unpruned the table and its
`token_hash` index bloat, slowing `/auth/refresh` and raising vacuum load. A scheduled pruning job
(delete rows past expiry beyond a 7-day forensic grace) holds it at ~2M rows steady — the job lives in
[operations.md](./operations.md). This is the platform's clearest unbounded-table risk
([hub capacity](../../../vcare-hub/architecture/capacity.md)).

## Connections & Redis
Each ECS task holds a small `knex` pool, so autoscaling the app tier can exhaust Postgres connections —
mitigated by PgBouncer + capped max tasks + replica reads ([operations.md](./operations.md)). Redis
(idempotency, rate-limit counters, service-token cache) is small, all-TTL'd, and **degrades gracefully**
on loss (CLAUDE.md §11). The platform sizing convention for both is in the
[hub deployment doc](../../../vcare-hub/architecture/deployment.md).
