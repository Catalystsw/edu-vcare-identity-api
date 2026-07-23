---
title: Identity & Access Service — Runbook
owner: identity-team
service: identity-service
status: stable
diataxis: how-to
last_verified: 2026-07-23
tags: [runbook, operations, on-call]
related: [service-card, observability, sessions-tokens]
---

# Runbook — identity-service

Operational doc for on-call. Task-oriented; assumes the service is deployed (for first-run see
[quickstart.md](./quickstart.md)).

## At a glance
| | |
|---|---|
| Health check | `GET /api/health` (checks Postgres + Redis) |
| Tier | 1 — synchronous, on the critical auth path for every service |
| Datastore | PostgreSQL (own schema) + Redis (sessions / idempotency) |
| Alert channel | `#alerts-identity` |

## Run it locally
```bash
cp .env.example .env    # DATABASE_URL, REDIS_URL, JWT_* keys, ARGON2_*, SERVICE_JWT_*, SERVICE_CLIENT_*
npm install
npm run migrate         # creates users, refresh_tokens, password_resets, email_verifications
npm run dev             # starts on PORT
```
Verify: `curl http://localhost:$PORT/api/health` → `{"status":"ok"}` when Postgres and Redis are up.

## Alerts → actions
| Alert | Likely cause | First action |
|---|---|---|
| `HealthCheckFailing` | Postgres or Redis unreachable | `GET /api/health` names the down dependency; restore connectivity. |
| `LoginFailureRateHigh` | brute-force / credential stuffing, or an outage | check rate-limit counters and DB health; the login endpoint is already rate-limited. |
| `RefreshReuseDetected` (spike) | token theft or a misbehaving client replaying refresh tokens | expected behavior is family revocation; confirm affected users, force re-login. |
| `InternalCallErrorRateHigh` | `/internal/*` failing → Care Case 2 degraded / Case 3 at risk | Case 3 (suspension) **must not degrade** — page immediately; check DB + service-token issuance. |

## Common operations
- **Rotate signing keys.** Publish the new **public** key to consumers (Care) first so both old and new
  are trusted, then roll Identity's **private** key (`JWT_*` env), then retire the old public key once
  no live access token was signed with it (bounded by the short access TTL). Refresh tokens continue to
  rotate normally.
- **Investigate a "suspended but still active" session.** By design, suspension revokes **all** refresh
  tokens immediately; a short-lived access token may still be valid until it expires. Confirm the
  `users.status` is `suspended` and that every `refresh_tokens` row for the user has `revoked_at` set
  (`GET /users/:id/sessions` should show none active). If refresh tokens remain, the suspension
  transaction did not complete — re-run `PATCH /internal/users/:id/status → suspended`; it is
  all-or-nothing. See [sessions-tokens.md](./architecture/sessions-tokens.md).
- **Re-issue email verification.** `POST /auth/resend-verification` (rate-limited) mints a fresh token
  and invalidates the prior one.
- **Force-logout a user everywhere.** `DELETE /users/:id/sessions` (admin or owner) revokes all refresh
  tokens.

## Incident notes
- **Never** read or log a password, hash, or token during an incident — the envelope's `correlationId`
  is how you correlate a client error to server logs.
- A degraded Redis does not silently drop sessions: handle failures gracefully and surface them via the
  health check rather than failing open.

## Escalation
identity-team → platform on-call. Cross-service impact (Care) → coordinate via the hub
`../vcare-hub`.
