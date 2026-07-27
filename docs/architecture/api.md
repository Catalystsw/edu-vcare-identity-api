---
title: Architecture — API Reference
owner: identity-team
service: identity-service
status: stable
diataxis: reference
last_verified: 2026-07-23
tags: [architecture, api, reference]
related: [system-design, security, integration]
---

# Architecture — API Reference

> **This page derives from [`contracts/openapi.yaml`](../../contracts/openapi.yaml).** If the two
> disagree, **the contract wins** — fix this page, not the contract. Every response uses the one
> platform envelope: success `{ success:true, data, meta? }`, error
> `{ success:false, error:{ code, message, correlationId } }`.

## Auth (`/auth`) — public + user-authenticated
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/auth/register` | public | Create a `pending` account; issues an email-verification token. Rate-limited. |
| `POST` | `/auth/login` | public | Verify credentials (argon2id); set httpOnly access cookie + issue rotating refresh. Rate-limited. |
| `POST` | `/auth/refresh` | refresh cookie | Rotate: issue a new refresh, revoke the presented one. Reuse of a revoked token → revoke the whole family. |
| `POST` | `/auth/logout` | cookie | Revoke the current session's refresh token; clear cookies. |
| `POST` | `/auth/verify-email` | public (token) | Consume an email-verification token; sets `email_verified_at`. |
| `POST` | `/auth/resend-verification` | public/cookie | Re-issue a verification token. Rate-limited. |
| `POST` | `/auth/forgot-password` | public | Issue a password-reset token. Always 200 (no account enumeration). Rate-limited. |
| `POST` | `/auth/reset-password` | public (token) | Consume a reset token, set a new password, revoke all sessions. Rate-limited. |
| `POST` | `/auth/change-password` | cookie | Change password for the authenticated user (requires current password). |
| `GET` | `/auth/me` | cookie | Return the authenticated user's public profile. |
| `PATCH` | `/auth/me` | cookie | Update own profile (name, avatar, phone, timezone, locale). |

## Users (`/users`) — admin / ownership
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/users` | admin | List users. **Cursor pagination** (`cursor, limit, sortBy, sortOrder`). |
| `GET` | `/users/:id` | admin or owner | Fetch a user's public profile. |
| `PATCH` | `/users/:id/status` | admin | Change account status (`active`/`suspended`/`rejected`). Suspension revokes all sessions. |
| `GET` | `/users/:id/sessions` | admin or owner | List a user's active sessions (refresh tokens). |
| `DELETE` | `/users/:id/sessions` | admin or owner | Revoke all of a user's sessions. |

## Internal (`/internal/*`) — service token ONLY
> These routes accept **only** a service token (client-credentials, `bearerAuth`), **reject user
> tokens**, are **network-isolated** from the public internet, and **never** trust a caller-supplied
> `X-User-Id`. See [integration.md](./integration.md).

| Method | Path | Purpose | Integration case |
|---|---|---|---|
| `POST` | `/internal/auth/token` | Client-credentials exchange: present `SERVICE_CLIENT_ID`/`SECRET`, receive a short-lived scoped service token. Rate-limited. | — (issuance; see [ADR 0005](../adr/0005-service-token-exchange-endpoint.md)) |
| `GET` | `/internal/users?ids=1,2,3` | Batch-hydrate public user records (single `IN` query, no N+1). **Max 100 ids per request.** | **Case 2** — degrade-tolerant. |
| `PATCH` | `/internal/users/:id/status` | Set account status (`active`/`rejected`/`suspended`). Suspension revokes all refresh tokens. Records a `user_status_events` audit row. | **Case 1** (verification unlock) and **Case 3** (suspension — must not degrade). |

## Operational (`/api`) — public
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/health` | public | Liveness/readiness: verifies **PostgreSQL and Redis**. `200 {status:"ok"}` / `503 {status:"degraded"}`. Used by ALB readiness/triage — see [operations.md](./operations.md). |

## Ownership & roles
- Role comes from the **verified JWT**; ownership is resolved **server-side**, never from client input.
- `/auth/me` and the `:id`-scoped reads are owner-or-admin; cross-user status changes are admin-only.
- See [security.md](./security.md) for the RBAC + ownership rules and rate-limited endpoints.
