---
title: "ADR 0007: JWT key distribution via env config (no JWKS)"
owner: identity-team
service: identity-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, jwt, keys, security]
related: [security, sessions-tokens, integration]
---

# ADR 0007 — JWT key distribution via env config (no JWKS)

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** identity-team

## Context
Care validates Identity-issued JWTs **locally**, so it needs Identity's **public** key. Signing stays
**asymmetric** (CLAUDE.md §14: Identity holds the private key, other services hold only the public key —
a shared symmetric secret would let Care forge tokens and is not an option). The open question was
*how* Care receives the public key: a discovery endpoint (`/.well-known/jwks.json`) or static config.

## Decision
Distribute keys via **environment config / secrets**, **no JWKS endpoint**:
- Identity holds the **private** signing key in its own env (Secrets Manager / SSM).
- Care holds Identity's **public** key in **its** env config.
- Key rotation is a coordinated config change across both services (publish the new public key to Care,
  cut Identity over to the new private key, retire the old) — documented in the
  [runbook](../runbook.md).

## Consequences
- ➕ No extra public endpoint to expose, cache, or defend; fewer moving parts for the MVP.
- ➕ Signing remains asymmetric — Care can verify but never mint tokens.
- ➖ Rotation requires coordinating an env change + redeploy across Identity and Care, rather than being
  a fetch-driven non-event. Acceptable at two services; revisit if the service count grows.
- ➖ No `kid`-based overlap handshake, so rotations must be sequenced carefully (runbook procedure).

## Alternatives considered
- **JWKS endpoint (`GET /.well-known/jwks.json`)** — makes rotation an ops non-event (publish new
  `kid`, overlap, retire old) with no Care redeploy, at the cost of an extra public endpoint and client
  caching logic. A strong candidate; deferred — reconsider when a third service (Phase-2 AI,
  [future.md](../architecture/future.md)) makes coordinated env rotation painful.
- **Symmetric shared secret (HS256)** — simplest distribution, but any holder can **forge** tokens;
  violates CLAUDE.md §14. Rejected outright.
