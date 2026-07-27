---
title: "ADR 0003: Identity service NFRs and token policy"
owner: identity-team
service: identity-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, nfr, tokens, service-scope]
related: [capacity, security, sessions-tokens]
---

# ADR 0003 — Identity service NFRs and token policy

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** identity-team
- **Service-scope.** The **platform** scale tier + SLOs are a hub decision —
  [hub ADR 0005](../../../vcare-hub/adr/0005-platform-scale-tier-and-slos.md). This ADR records only the
  **Identity-specific** NFRs that refine them.

## Context
Within the platform's regional-growth tier and SLOs (hub ADR 0005), Identity needs its own concrete
policy for tokens, retention, and abuse handling — decisions that only concern this service.

## Decision
| NFR (Identity-specific) | Value |
|---|---|
| Dominant constraint | **argon2** CPU/RAM per hash — Identity is CPU-bound, not QPS-bound ([capacity.md](../architecture/capacity.md)) |
| Access-token TTL | 15 min (bounds the "revoked user keeps a valid access token" window) |
| Refresh-token TTL | 14 days, rotating |
| `refresh_tokens` retention | prune expired/revoked rows past a 7-day forensic grace (scheduled job) |
| `/internal/users?ids=` cap | 100 ids per request |
| Failed-login policy | **rate-limit + WAF only, no account lockout** (lockout is a DoS vector against real users) |

Platform-level targets Identity inherits (availability 99.9%, latency classes, degradation window) are
**not** re-decided here — see hub ADR 0005 / [nfr-slo.md](../../../vcare-hub/architecture/nfr-slo.md).

## Consequences
- ➕ A short access TTL bounds stale-authorization ([ADR 0002](./0002-rotating-refresh-tokens-and-session-revocation.md)).
- ➕ Rate-limit-only login avoids lockout-as-DoS.
- ➖ Rotation + retention makes `refresh_tokens` the storage growth risk → a scheduled pruning job
  ([operations.md](../architecture/operations.md)).
- ➖ No account lockout leaves targeted brute-force to rate-limiting + WAF; revisit with MFA if abuse
  data warrants ([future.md](../architecture/future.md)).

## Alternatives considered
- **Account lockout after N failures** — stronger against targeted brute-force but a DoS vector against
  real users and adds unlock flows. Rejected for MVP.
- **Longer access TTL** — fewer refreshes but a wider stale-authorization window. Rejected; the short
  TTL is the security lever.
