---
title: Architecture — Integration (Service-to-Service)
owner: identity-team
service: identity-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, integration, internal, service-token]
related: [security, sessions-tokens, api]
---

# Architecture — Integration (Service-to-Service)

How Identity lets **Care** act on accounts without touching Identity's database. Two mechanisms:
Care **validates JWTs locally** (see [sessions-tokens.md](./sessions-tokens.md)) and, for the few
state changes it needs, calls the **`/internal/*`** surface with a **service token**.

## The service-token flow (Identity is the issuer)
Identity exposes a **client-credentials exchange**. There is **no static forever-key**.

```
Care ──▶ POST (token exchange)  { SERVICE_CLIENT_ID, SERVICE_CLIENT_SECRET }
     ◀── { service_token }  (short-lived, scoped)
Care ──▶ /internal/*  Authorization: Bearer <service_token>
```

`/internal/*` routes:
- accept **only** service tokens (`bearerAuth`);
- **reject user tokens** — a stolen user cookie can never reach the internal surface;
- are **network-isolated** from the public internet (reachable only service-to-service);
- **never** trust a caller-supplied `X-User-Id` — the target user is always the path `:id`.

See the **`cross-service-integration`** project skill before touching any `/internal/*` route.

## NFRs on internal calls
- Callers time out at **2s** with **retry + backoff**.
- The **correlation / request id** is propagated on the inbound call and echoed, so one logical request
  is traceable across Care → Identity (see [observability.md](./observability.md)).

## The three Care → Identity cases
| # | Trigger | Call | Failure policy |
|---|---|---|---|
| **1 — Verification unlock** | An admin/Care approves or rejects a pending doctor. | `PATCH /internal/users/:id/status` → `active` or `rejected`. Identity owns the **account-state** transition; Care owns the **medical judgment**. | Standard: retriable; the account simply stays `pending` until it succeeds. |
| **2 — Batch hydration** | Care renders a list and needs user display data. | `GET /internal/users?ids=1,2,3` — single `IN` query, **no N+1**. | **Degrade-tolerant.** If Identity is slow/unavailable, Care shows a reduced view (e.g. names missing) rather than failing the whole page. |
| **3 — Suspension** | An account must be shut off (abuse, safety). | `PATCH /internal/users/:id/status` → `suspended`. Identity flips status **and revokes ALL refresh tokens** immediately (the security half — see [sessions-tokens.md](./sessions-tokens.md)). | **Must NOT degrade.** A suspension that "half-applied" leaves a live session on a banned account. The status change and session revocation are one all-or-nothing transaction. |

## Why this shape
- Care never reads Identity's tables → both services stay independently deployable.
- The status lives in the JWT, so most authorization needs **zero** internal calls; `/internal/*` is
  reserved for genuine state changes and batch reads.
