---
title: "ADR 0005: Service-token exchange endpoint (POST /internal/auth/token)"
owner: identity-team
service: identity-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, service-token, internal, contract]
related: [integration, security, api]
---

# ADR 0005 — Service-token exchange endpoint (`POST /internal/auth/token`)

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** identity-team

## Context
The whole S2S model (CLAUDE.md §14, [integration.md](../architecture/integration.md), hub
[ADR 0003](../../../vcare-hub/adr/0003-service-token-s2s-auth.md)) depends on a **client-credentials
exchange** — Care presents `SERVICE_CLIENT_ID`/`SECRET` and receives a short-lived scoped service token
to call `/internal/*`. The flow was described in prose but the **endpoint was missing from the OpenAPI
contract**, which is the source of truth. It had to be pinned down: which path, and on which surface.

## Decision
Expose **`POST /internal/auth/token`** — a client-credentials grant that returns a short-lived, scoped
service token:

```
POST /internal/auth/token
  { "grant_type": "client_credentials",
    "client_id": "...", "client_secret": "..." }
→ 200 { "access_token": "<jwt>", "token_type": "Bearer",
        "expires_in": 300, "scope": "internal.users:read internal.users:write" }
```

- Lives on the **network-isolated `/internal` surface** (served by the internal-scheme ALB —
  [operations.md](../architecture/operations.md)), so it is unreachable from the public internet.
- **Rate-limited** (S2S credential-abuse surface, CLAUDE.md §14).
- The issued token is what every other `/internal/*` route validates via `bearerAuth`; **user tokens are
  rejected** everywhere on `/internal/*`.
- **No static forever-key** — tokens are short-lived and re-fetched (Care caches them until near
  expiry).

## Consequences
- ➕ The contract now fully describes the S2S flow end-to-end; no undocumented endpoint the whole
  integration silently relies on.
- ➕ Keeping the exchange under `/internal` means the credential surface is not internet-exposed.
- ➖ Care must obtain (and cache/refresh) a token before its first `/internal/*` call — handled in Care's
  [integration-and-resilience.md](../../../vcare-care-api/docs/architecture/integration-and-resilience.md).

## Alternatives considered
- **`POST /auth/service-token` on the public surface** — simpler routing, but places an S2S-only
  credential endpoint on the internet-facing ALB, weakening the network-isolation stance. Rejected.
- **A static shared API key** — no exchange, but a long-lived forever-key contradicts CLAUDE.md §14 and
  has no rotation/scoping story. Rejected.
