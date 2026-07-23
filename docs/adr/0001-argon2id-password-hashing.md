---
title: "ADR 0001: argon2id for password hashing"
owner: identity-team
service: identity-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, security, passwords]
related: [security, sessions-tokens]
---

# ADR 0001 — argon2id for password hashing

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** identity-team

## Context
Identity stores user credentials and is the platform's trust anchor: a credential-store compromise
affects every service. We must pick a password-hashing scheme that is memory-hard (resists GPU/ASIC
cracking), widely audited, and parameterizable as hardware improves. The realistic candidates are
**bcrypt** (mature, ubiquitous, CPU-bound, 72-byte input cap) and **argon2id** (Password Hashing
Competition winner, memory-hard, tunable memory/iterations/parallelism).

## Decision
Use **argon2id** as the password-hashing algorithm, with parameters (memory, iterations, parallelism)
supplied via env (`ARGON2_*`), never hardcoded. **bcrypt** is retained only as a **documented
fallback** for environments where the argon2 native binding is unavailable. Plaintext passwords and
hashes are never logged and never returned in any response or DTO.

## Consequences
- ➕ Memory-hardness raises the cost of offline cracking far above bcrypt at equivalent latency.
- ➕ No silent truncation of long passphrases (bcrypt's 72-byte cap is a footgun).
- ➕ Parameters are tunable in env as hardware improves, without a code change.
- ➖ argon2 uses a native binding — CI and container images must build/install it; the bcrypt fallback
  exists precisely for constrained environments.
- ➖ Memory-hard hashing costs more RAM per concurrent login; login throughput must be capacity-planned
  and the endpoint is rate-limited (see [security.md](../architecture/security.md)).

## Alternatives considered
- **bcrypt only** — mature and simple, but CPU-bound (weaker against GPU attacks) and caps input at 72
  bytes. Kept as a fallback, not the default. Rejected as the primary.
- **scrypt / PBKDF2** — scrypt is memory-hard but less ergonomic here; PBKDF2 is not memory-hard.
  Rejected.
