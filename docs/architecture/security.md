---
title: Architecture — Security
owner: identity-team
service: identity-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, security, rbac, secrets]
related: [sessions-tokens, integration, api]
---

# Architecture — Security

Identity is the platform's trust anchor, so its security posture is **stricter than the baseline**.

## Password hashing
- **argon2id** is the hashing algorithm (memory-hard, resistant to GPU cracking). **bcrypt** is a
  documented fallback only — see [ADR 0001](../adr/0001-argon2id-password-hashing.md).
- Plaintext passwords and hashes are **never** stored beyond the hash column, and **never logged**.
- Parameters (memory, iterations, parallelism) come from env (`ARGON2_*`), never hardcoded.

## Tokens & cookies
- The **access token** is a short-lived JWT delivered in an **httpOnly** cookie (not readable by JS),
  `Secure` + `SameSite` set; its `maxAge` is derived via `pkg/utils/time.ts`, never inline ms math.
- The **refresh token rotates** and is delivered in its own httpOnly cookie; only its hash is stored.
- JWT signing uses an **asymmetric** key: Identity holds the private key, other services hold only the
  public key. Full lifecycle in [sessions-tokens.md](./sessions-tokens.md).
- **Key distribution is via env config, not a JWKS endpoint** — Identity's private key and Care's copy
  of the public key are supplied through env/secrets; rotation is a coordinated config change (runbook).
  See [ADR 0007](../adr/0007-jwt-key-distribution-via-env.md).

## RBAC + ownership (deny-by-default)
- Every endpoint is authorized: role from the **verified JWT**, ownership resolved **server-side**.
- A user reads/edits only their **own** profile and sessions (`/auth/me`, owner-scoped `:id` routes).
- Cross-user status changes (`PATCH /users/:id/status`) are **admin-only**.
- Client-supplied identity (`X-User-Id`, body `userId`) is **never** trusted for authorization.

## Service-to-service auth
- `/internal/*` accepts **only** short-lived scoped **service tokens** (client-credentials exchange),
  **rejects user tokens**, is **network-isolated**, and **never** trusts `X-User-Id`. No static
  forever-key. See [integration.md](./integration.md).

## Rate limiting
Rate-limited endpoints (abuse / brute-force / enumeration surfaces):
- `POST /auth/login` — credential stuffing.
- `POST /auth/register` — signup abuse.
- `POST /auth/forgot-password` and `POST /auth/reset-password` — reset abuse; `forgot-password` also
  returns 200 regardless of whether the account exists (no account enumeration).
- `POST /auth/resend-verification` — email-bombing.
- `POST /internal/auth/token` — the service-token exchange (S2S credential abuse).

**Failed-login policy (MVP):** progressive rate-limiting + ALB WAF rate rules, **no hard account
lockout** — lockout is a DoS vector against real users. Revisit alongside MFA if abuse data warrants.
See [ADR 0003](../adr/0003-identity-nfrs-and-token-policy.md).

## Secrets
- All secrets are `zod`-validated env with **no defaults**: `JWT_ACCESS_SECRET`/private key,
  `JWT_REFRESH_SECRET`, `ARGON2_*`, `SERVICE_JWT_*`, `SERVICE_CLIENT_ID`/`SECRET`, `DATABASE_URL`,
  `REDIS_URL`. Never add an env var without adding it to the schema; never commit a secret.

## Transport & headers
- `helmet` security headers; CORS configured to known origins.
- One error envelope everywhere: `{ success:false, error:{ code, message, correlationId } }` — error
  messages never leak whether an email exists or whether a hash matched.
