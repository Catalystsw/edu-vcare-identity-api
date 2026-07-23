---
title: Architecture — Sessions & Tokens
owner: identity-team
service: identity-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, tokens, sessions, jwt]
related: [security, integration, data-model]
---

# Architecture — Sessions & Tokens

How Identity models a "session" and how other services trust it. Rationale +
alternatives: [ADR 0002](../adr/0002-rotating-refresh-tokens-and-session-revocation.md).

## Two tokens, two jobs
| | Access token | Refresh token |
|---|---|---|
| Lifetime | **Short** (minutes) | **Longer** (days), but **rotates** on every use |
| Carries | `user_id, role, status` (+ standard JWT claims) | opaque; only its **hash** is stored server-side |
| Delivered | httpOnly cookie | httpOnly cookie |
| Validated by | **Care, locally**, with the shared public key — no call to Identity | Identity only, on `/auth/refresh` |
| Backed by a row? | No (stateless) | Yes — one `refresh_tokens` row = one session |

Because the access token is short-lived and stateless, Care authorizes **off Identity's request
path**. The trade-off — a revoked user keeps a valid access token until it expires — is bounded by the
short TTL and closed immediately for the refresh side (below).

## JWT claims used by Care
The access token carries `user_id`, `role` (`patient|doctor|admin`), and `status`
(`pending|active|suspended|rejected`). Care makes its authorization decision from these claims
**locally**; it does not query Identity per request. This is why account status lives **in the token**,
not only in the DB.

## Rotation & reuse detection
1. Client presents refresh token R1 at `/auth/refresh`.
2. Identity validates R1's hash, **revokes R1** (`revoked_at`), and issues a fresh R2.
3. If a token that is **already revoked** is presented again, that is a reuse signal (token theft or a
   replayed request) → Identity **revokes the entire token family** for that user, killing every live
   session. The user must log in again.

A "family" is the chain of refresh tokens descended from one login; revoking the family closes every
descendant at once.

## Suspension revokes everything (security-critical)
When an account is set to `suspended` (via `PATCH /users/:id/status` or the internal
`PATCH /internal/users/:id/status` — **Case 3**), Identity **revokes ALL of that user's refresh
tokens immediately**. This kills live sessions rather than waiting for tokens to expire: a suspended
doctor cannot keep working on a still-valid session. The short-lived access token expires on its own
shortly after; the refresh path is closed at once. This is the **security half** of Integration
Case 3 — it **must not degrade** (see [integration.md](./integration.md)).

## Session surfaces
- `GET /users/:id/sessions` — list a user's active refresh tokens (owner or admin), showing
  `device_info` and timestamps.
- `DELETE /users/:id/sessions` — revoke all of a user's sessions (owner or admin), e.g. "log out
  everywhere".
- `POST /auth/logout` — revoke the current session's refresh token and clear cookies.
- `POST /auth/reset-password` and a password change also revoke existing sessions.
