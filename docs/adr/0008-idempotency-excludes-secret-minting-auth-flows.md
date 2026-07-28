---
title: "ADR 0008: Idempotency excludes secret-minting auth flows (login & refresh)"
owner: identity-team
service: identity-service
status: accepted
date: 2026-07-28
diataxis: explanation
last_verified: 2026-07-28
tags: [adr, decision, idempotency, sessions, security, tokens]
related: [sessions-tokens, security, 0002-rotating-refresh-tokens-and-session-revocation]
---

# ADR 0008 — Idempotency excludes secret-minting auth flows (login & refresh)

- **Status:** Accepted • **Date:** 2026-07-28 • **Deciders:** identity-team (autonomous build, User Story 1)

## Context
CLAUDE.md §10 mandates the Redis-backed idempotency middleware on **all** state-changing routes so a
client retry replays the first response instead of repeating the side effect. To make a retry actually
useful, the middleware must replay the **whole** first response — including any `Set-Cookie` headers.

But two auth flows deliver a **fresh secret in a cookie on every successful call**:
- `POST /auth/login` sets `access_token` + a brand-new `refresh_token`.
- `POST /auth/refresh` **rotates**: it revokes the presented refresh token and issues a new one (ADR 0002).

Replaying their responses from the idempotency store therefore requires persisting the **raw refresh
token** (inside the cached `Set-Cookie`) in Redis for the key's TTL. That directly violates the
refresh-token threat model — CLAUDE.md §7/§8/§14 and [sessions-tokens.md](../architecture/sessions-tokens.md):
**only the SHA-256 hash of a refresh token is ever stored server-side.** A Redis read would otherwise
yield replayable live sessions. (This was caught in code review of the `auth` module: an interim
Set-Cookie-caching fix persisted the raw token and had to be reverted.)

So "idempotency everywhere" (§10) and "no raw token at rest" (§7/§8/§14) are in direct conflict for
exactly these two routes. Security is the stricter rule and wins.

## Decision
1. **The idempotency middleware never persists `Set-Cookie`** (or any secret). Its store holds only
   `{ statusCode, body }`.
2. **`POST /auth/login` and `POST /auth/refresh` are exempt from `idempotency`.** They are not
   idempotency-replay-safe by nature: each call legitimately mints a *fresh* session. No `Idempotency-Key`
   is required or accepted on them. (Neither route declares the header in `contracts/openapi.yaml`, so the
   exemption is consistent with the source of truth.)
3. **Register, logout, profile PATCH, and session revoke-all keep idempotency** — none of them return a
   secret in the body or a persisted-token cookie (register sets no cookie; logout only *clears* cookies;
   revoke-all/PATCH set none).
4. **Refresh keeps hard reuse detection (ADR 0002) with no retry-replay cushion.** Presenting an
   already-revoked refresh token → revoke the whole family → `401`, with **no** idempotency short-circuit.

## Consequences
- ➕ No raw/replayable refresh token is ever written to Redis; the "hash-only at rest" invariant holds.
- ➕ The middleware stays simple and can never leak a secret regardless of which route uses it.
- ➖ **Accepted trade-off:** if a client's `POST /auth/refresh` response is lost in transit (network drop
  precisely during the refresh round-trip), the client still holds the now-revoked token; presenting it
  trips reuse detection and the **family is revoked → the user must log in again.** The window is tiny and
  the failure mode is *safe* (re-auth), not insecure. Login has no such issue — a lost login response just
  means the client logs in again, minting an independent session.
- ➖ A minor, explicit deviation from CLAUDE.md §10's blanket "all state-changing routes" wording, bounded
  to the two secret-minting flows and justified by §7/§8/§14.

## Alternatives considered
- **Cache `Set-Cookie` in the idempotency store (encrypted).** Restores retry-replay for refresh but adds
  an at-rest encryption scheme + key management for a rare edge; over-engineered for MVP. Rejected now.
- **Rotation grace window** (accept the immediately-previous refresh token for N seconds and re-return its
  child). Solves the retry case but requires re-serving the child token value (which we deliberately do not
  store) or a more complex family-state machine. **Deferred** — noted in
  [future.md](../architecture/future.md) as the eventual hardening if retry-driven re-logins prove painful.
- **Stateful (deny-list) refresh** — defeats the local-validation design (ADR 0002). Rejected.
