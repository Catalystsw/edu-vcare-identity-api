---
title: Architecture — Observability
owner: identity-team
service: identity-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, observability, logging, health]
related: [integration, runbook, security]
---

# Architecture — Observability

## Structured logging
- Logs are **structured JSON** via the custom `Logger` — one object per line, no emojis.
- Every log line carries the **`correlationId`** when available; errors include the **stack trace**.
- **Never log** passwords, password hashes, tokens, reset/verification tokens, or any secret. Log the
  account's `public_id`, never sensitive fields.
- Log at appropriate levels (`info` for lifecycle, `error` for handled failures with stack).

## Correlation / request id
- Middleware assigns `req.correlationId` from an inbound `x-correlation-id` header, or mints a new
  UUID, and echoes it back as `X-CorrelationId`.
- The id is **propagated on outbound internal calls** (Care ↔ Identity), so one logical request is
  traceable end-to-end across services.
- The same id appears in the **error envelope** (`error.correlationId`), so a client-reported error
  maps straight to the server logs.

## Health checks
- `GET /api/health` verifies **PostgreSQL and Redis** connectivity.
- `200 { status: "ok" }` when both are reachable; `503 { status: "degraded" }` naming which dependency
  is down. Used by the platform's liveness/readiness probes and the runbook's first triage step.

## What to watch (operational signals)
- Auth failure rate on `/auth/login` (brute-force / outage signal).
- Refresh **reuse-detection** events (token theft signal — triggers family revocation).
- `/internal/*` latency and error rate — Care's Case 2 (degrade) and Case 3 (must-not-degrade) both
  depend on these staying healthy.
- Health-check failures → see the [runbook](../runbook.md).
