---
title: "ADR 0009: The internal numeric id is exposed in the User response"
owner: identity-team
service: identity-service
status: accepted
date: 2026-07-28
diataxis: explanation
last_verified: 2026-07-28
tags: [adr, decision, api, data-model, security]
related: [data-model, api, 0002-rotating-refresh-tokens-and-session-revocation]
---

# ADR 0009 — The internal numeric id is exposed in the `User` response

- **Status:** Accepted • **Date:** 2026-07-28 • **Deciders:** identity-team (autonomous build)

## Context
CLAUDE.md §4 says `uuid` is public-facing and `bigserial` is the internal PK. But the platform made an
earlier, load-bearing choice (auth spec decision #1): the **access-token JWT carries the internal
`user_id`**, and the cross-service surface (`GET /internal/users?ids=1,2,3`, `PATCH /internal/users/:id/status`,
`GET/PATCH /users/:id`) is **keyed on the internal numeric id** — because Care correlates on it without a
UUID→id lookup. `contracts/openapi.yaml` (the source of truth) therefore lists `User.id: int64` as a
required response field, and `UserResponseDto.from()` serializes both `id` and `public_id`.

That leaves the public `User` body exposing a **sequential, enumerable** identifier — in tension with §4.
This ADR records the deliberate resolution rather than leaving it as accidental doc/contract drift.

## Decision
**Keep the internal `id` in the `User` response, as the contract specifies.** The internal id is already
an externally-visible correlation key (JWT claim + path params consumed by Care); hiding it from the
response body while exposing it everywhere else would be inconsistent and would force a UUID→id mapping
on every Care internal call. `public_id` (UUID) remains present for consumers that prefer an opaque id.

## Consequences
- ➕ One identifier (`id`) correlates a user across the JWT, `/users/:id`, and `/internal/users` with no
  extra lookup — the whole point of decision #1.
- ➖ The response leaks a **sequential** id, so total user count / growth rate is inferable and ids are
  guessable. This is bounded by: **authorization is enforced server-side** (a guessable id grants nothing —
  RBAC + ownership gate every read/write), and ids are identifiers, not secrets.
- ➖ A minor, explicit deviation from CLAUDE.md §4's "uuid public-facing" convention, scoped to this field
  and justified by the S2S correlation design.

## Alternatives considered
- **Drop `id` from the public `User` body, expose only `public_id`.** More aligned with §4 and removes the
  enumeration signal — but requires Care to resolve UUID→internal-id for every `/internal/*` call (or the
  whole platform to re-key on UUID), a larger cross-service change. **Deferred**: if enumeration becomes a
  concern, re-key the external surface on `public_id` in one coordinated change and drop `id` from the wire.
- **Expose `id` only on `/internal/*`, not the user-facing `/auth/me` · `/users/:id`.** Splits the response
  shape by surface, complicating the shared `UserResponseDto`; rejected for MVP.
