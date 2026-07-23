---
title: "ADR 0002: Rotating refresh tokens and session revocation"
owner: identity-team
service: identity-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, tokens, sessions]
related: [sessions-tokens, security, integration]
---

# ADR 0002 — Rotating refresh tokens and session revocation

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** identity-team

## Context
Care must authorize requests **without calling Identity on every request** — so the access token is a
short-lived, stateless JWT carrying `user_id, role, status`, validated locally with the shared public
key. But statelessness has a cost: you cannot revoke a stateless access token before it expires. We
need (a) long-lived sessions without long-lived stateless tokens, (b) a way to detect stolen refresh
tokens, and (c) a way to **immediately** kill a suspended account's sessions (Integration Case 3).

## Decision
- **Short-lived access token + long-lived _rotating_ refresh token.** Every call to `/auth/refresh`
  issues a new refresh token and **revokes the presented one**; only the token **hash** is stored (one
  `refresh_tokens` row per session).
- **Reuse detection → revoke the family.** Presenting an already-revoked refresh token signals theft or
  replay; Identity revokes the **entire token family** for that user.
- **Suspension revokes ALL refresh tokens** for the user in a single all-or-nothing transaction, so a
  suspended account's live sessions die immediately (the short access token expires on its own shortly
  after). This is the security half of Integration Case 3 and **must not degrade**.

## Consequences
- ➕ Care authorizes locally off Identity's request path — the whole point of putting `status` in the
  JWT.
- ➕ Stolen refresh tokens are self-limiting: first reuse trips family revocation.
- ➕ Suspension is effective in bounded time (immediate on the refresh path; ≤ access-token TTL on the
  access path).
- ➖ A revoked user keeps a valid **access** token until it expires — mitigated by keeping the access
  TTL short.
- ➖ Rotation writes a row per refresh and requires careful transactional handling of the revoke +
  issue step; the `refresh_tokens` table needs a hash index and periodic cleanup of expired rows.

## Alternatives considered
- **Long-lived non-rotating refresh token** — simpler, but a leaked token is valid until expiry with no
  theft signal. Rejected.
- **Stateful access tokens (per-request check against Identity)** — instant revocation, but puts
  Identity on every request's critical path, defeating local validation. Rejected.
- **Deny-list of revoked access tokens in Redis** — closes the access-token window but reintroduces a
  shared-state lookup per request. Deferred; the short TTL is sufficient for the MVP.
