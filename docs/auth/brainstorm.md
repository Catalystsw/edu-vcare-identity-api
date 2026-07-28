---
title: "Auth — Brainstorm"
owner: identity-team
service: identity-service
module: auth
status: draft
diataxis: explanation
last_verified: 2026-07-28
tags: [auth, brainstorm, module, user-story-1]
related: [sessions-tokens, security, data-model, api]
---

# Auth — Brainstorm

**User Story 1 — "Self-Service Identity Lifecycle", module 1 of 4.** The foundation module:
account creation, credential verification, and access-token issuance. Everything else in the
service authenticates against what this module establishes.

> The brief is **already well-specified** by the source-of-truth contract and the architecture docs,
> so this is a *note-and-move-on* brainstorm (per `/develop-feature-e2e` Phase 1). The only genuinely
> open items are the cross-module transactional seams (§ Open questions), which the spec must resolve.

## Scope (this module)
Endpoints owned by `auth` (per `contracts/openapi.yaml`, tag `auth`):

| Endpoint | Job |
|---|---|
| `POST /auth/register` | Create a `pending` account (argon2id) **and** issue an email-verification token, transactionally. |
| `POST /auth/login` | Verify credentials, set httpOnly access cookie, issue the first rotating refresh cookie. |
| `POST /auth/logout` | Revoke the current session's refresh token, clear cookies. |
| `GET /auth/me` | Return the caller's own public profile. |
| `PATCH /auth/me` | Partial self-update (never role/status/email-verification). |

`POST /auth/refresh` is **deferred to the `sessions` module** (rotation + reuse detection live there);
`auth` only issues the *first* refresh token at login.

## Locked decisions (from contract / ADRs / scaffold — do not relitigate)
- **Password hashing:** argon2id, params from `env.argon2` (`ARGON2_*`). Never log/store plaintext or hash. (ADR 0001)
- **Access token:** RS256 JWT signed with `env.jwt.accessPrivateKey`, TTL `env.jwt.accessTtl` (15m), carrying
  `user_id, role, status`; delivered in an **httpOnly** cookie (`ACCESS_COOKIE = "access_token"`), `Secure`+`SameSite`. (security.md, sessions-tokens.md)
- **`authenticate` middleware already exists** (`lib/auth/authenticate.ts`) and sets `req.user = {userId, role, status}`. `auth` reuses it for `/auth/me`.
- **Error envelope:** `AppError` instances in the module's `errors.ts`; login must not reveal whether an email exists (generic `InvalidCredentials`, 401). (security.md)
- **Rate limiting:** `register` and `login` are rate-limited surfaces (security.md). Middleware wiring per CLAUDE.md §14.
- **Idempotency:** state-changing POSTs (`register`, `login`, `logout`) run behind the Redis idempotency middleware (CLAUDE.md §10).
- **Data model:** `users` table exactly as `docs/architecture/data-model.md` (bigserial `id`, `public_id` uuid, partial-unique `email WHERE deleted_at IS NULL`, soft-delete). No `users` migration exists yet — this module writes it. (write-migration skill)
- **Cross-module rule (CLAUDE.md §5):** cross-module writes go through **services**, never another module's repository.

## Open questions (spec must resolve — scope-affecting, surface at the spec checkpoint)
1. **JWT `user_id` claim = internal `id` or `public_id`?** `/internal/users?ids=` and the `/users/:id`
   path params are **internal bigint ids**, and Care correlates on them, which argues the token `sub`/`user_id`
   is the **internal id**. Confirm, since it's baked into every downstream service. *(Recommend: internal `id`.)*
2. **Register's transactional seam.** CLAUDE.md §8 requires user + verification token written **all-or-nothing**.
   The `email_verifications` table is owned by the `email-verification` module (module 3). Resolution options:
   (a) `auth.register` calls an `EmailVerificationService.issue(userId, conn)` primitive within its own trx
   (clean ownership, needs that primitive built now); (b) `auth` writes the token row directly (violates
   ownership). *(Recommend (a) — build the minimal issuance primitive as part of this slice; module 3 adds verify/resend.)*
3. **Login's refresh-token seam.** Issuing the first refresh token writes the `refresh_tokens` table, owned by
   the `sessions` module (module 2). Same options as #2. *(Recommend: `auth.login` calls a
   `SessionService.issue(userId, deviceInfo, conn)` primitive; module 2 adds rotation/reuse/revoke.)*
4. **Which migrations does `auth` own?** At minimum `users`. The `refresh_tokens` and `email_verifications`
   tables are consumed at login/register — decide whether their migrations land here (append-only, shared) or
   in their owning modules with `auth` depending on the tables existing. *(Recommend: `auth` ships `users`;
   `refresh_tokens` + `email_verifications` migrations ship with the minimal issuance primitives above.)*
5. **`device_info` source for the first session** — from `User-Agent` header? Confirm parsing/labelling.

## Non-goals (this module)
Refresh rotation & reuse detection (sessions), session list/revoke-all (sessions), verify/resend
(email-verification), forgot/reset/change password (password-management), any `/users` admin surface, any `/internal/*`.

## Build order (CLAUDE.md §17)
Migration(s) → entity → request DTOs → response DTOs → repository fns → service (register in `container.ts`)
→ controller (register) → `routes.ts` → mount in `src/routes.ts` → tests → manual CURL.
