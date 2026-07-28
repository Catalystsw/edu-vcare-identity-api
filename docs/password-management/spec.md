---
title: "Password Management — Spec"
owner: identity-team
service: identity-service
module: password-management
status: approved
diataxis: reference
last_verified: 2026-07-28
tags: [password-management, spec, module, user-story-2]
related: [brainstorm, security, data-model, sessions-tokens, 0002-refresh-token-rotation-and-family-revoke, 0008-idempotency-excludes-secret-minting-auth-flows]
---

# Password Management — Spec

**User Story 2, module 4 of 6 (first of US2).** Owns the `password_resets` table and the three
password-lifecycle endpoints: `POST /auth/forgot-password`, `POST /auth/reset-password`, and
`POST /auth/change-password`. It **reuses** argon2id hashing (extracted from `auth`), the
session-revocation machinery (`sessions`), and the `auth`-owned user read/write seams — it re-implements
none of them.

> **Source of truth.** This spec MIRRORS [`contracts/openapi.yaml`](../../contracts/openapi.yaml)
> (tag `auth`: `POST /auth/forgot-password`, `POST /auth/reset-password`, `POST /auth/change-password`).
> Where prose and contract disagree, **the contract wins** — such conflicts are listed under
> [Open Questions](#9-open-questions) rather than silently resolved.
>
> **Doc altitude (hub [ADR 0004](../../../vcare-hub/adr/0004-doc-altitude-split.md)).** This is a
> SCOPED service doc — only Identity's own password-management internals. Platform-altitude context
> (NFR/SLO, argon2 capacity budget, deployment) lives in the hub and is linked, never copied.
>
> **Status is `approved`** — the brainstorm decisions (1–6) were pre-resolved for the autonomous run; no
> blocking Open Questions remain. Ready for Implementation.

---

## 1. Overview

### What the module owns
The three password endpoints and the `password_resets` table (new migration
[`20260728120004_create_password_resets.ts`](../../src/migrations/20260728120004_create_password_resets.ts),
added by this slice):

| Endpoint | Job | Auth |
|---|---|---|
| `POST /auth/forgot-password` | Issue a single-use reset token **if the account exists**. Invalidates any prior outstanding token, then inserts a fresh one (one trx). Hands the raw token to the async notification path. **Always `200`** (no account enumeration). Rate-limited. | none (email in body) |
| `POST /auth/reset-password` | Consume a single-use token → set a new argon2id hash → **revoke ALL of the user's sessions** — all in one trx. `410 TokenExpiredOrUsed` on an unknown/expired/used token. Rate-limited. | none (token in body) |
| `POST /auth/change-password` | Verify the caller's **current** password → set the new hash → **revoke OTHER sessions**, keeping the caller's own. `401 InvalidCredentials` on a wrong current password. | `authenticate` (cookie) |

### Key principles
- **Reset tokens hashed at rest.** `password_resets.token` stores the SHA-256 hex of the secret
  ([`pkg/crypto/token.ts`](../../src/pkg/crypto/token.ts) `hashToken`); the raw token travels only in the
  user's email link and is **never** logged or persisted in the clear ([security.md](../architecture/security.md)).
- **Single-use + expiring.** A reset token is valid once, before `expires_at`; a second use or an expired
  token is `410 TokenExpiredOrUsed`. Enforced by a `FOR UPDATE` row lock + a `markUsed` `WHERE used_at IS
  NULL` guard + an `isPast(expires_at)` check.
- **A password change must not leave old sessions live (ADR 0002 / [sessions-tokens.md](../architecture/sessions-tokens.md)).**
  `reset-password` revokes **ALL** refresh tokens (`SessionService.revokeAllForUser`) — the user proved
  control of the mailbox, not the old sessions, so every session dies. `change-password` revokes **OTHER**
  sessions (`SessionService.revokeAllExcept(userId, callerRefreshToken)`) — an authenticated user rotating
  their own password keeps the session they are acting from, and kicks every other device.
- **argon2id hashing is reused, never re-implemented.** All hashing/verification goes through a shared
  `PasswordService` (extracted from `AuthService`) over the `ARGON2_*` env parameters
  ([ADR 0001](../adr/0001-argon2id-password-hashing.md)). Plaintext passwords and hashes are never logged.
- **No account enumeration (decision 6).** `forgot-password` returns the identical `200 SuccessMessage`
  whether or not the email exists; it is rate-limited (reset-abuse surface, §14).
- **Notifications never block a state change (§18).** `forgot-password` hands the raw token to a
  fire-and-forget notification hook; a send failure must not fail the request, and the raw token never
  enters a log line. Actually sending the email is out of scope (§18).
- **Cross-module access via services, never repositories (§5).** Reading a user (by email for `forgot`, by
  id for `change`) and writing `users.password_hash` go through `auth`-owned service seams; revoking
  sessions goes through the `sessions` service — never a cross-module repository import.

### Dependencies on other modules (the seams)
`password-management` must read/write the `users` table (owned by `auth`), hash passwords (owned by
`auth`), and revoke sessions (owned by `sessions`). To honour §5 and keep the DI graph acyclic it consumes
narrow, `conn`-composable seams:

| Seam (owner) | Signature | Used by | Change in this slice |
|---|---|---|---|
| `PasswordService` (`auth`) | `hash(plain): Promise<string>` · `verify(hash, plain): Promise<boolean>` | `reset` (hash new) · `change` (verify current + hash new) | **NEW seam class** — extracted from `AuthService`'s inline argon2 (decision 2) |
| `UserReaderService` (`auth`) | `findLiveByEmail(email, conn?): Promise<UserEntity \| null>` | `forgot` (resolve the account) | **reused** — added by module 3 (email-verification). If not yet present, add it (wraps `userRepository.findByEmail`). |
| `UserReaderService` (`auth`) | `findActiveById(id, conn?): Promise<UserEntity \| null>` | `change` (load the caller's `password_hash`) | **already exists** — reused as-is |
| `UserWriterService` (`auth`) | `setPasswordHash(userId, hash, conn?): Promise<void>` | `reset` · `change` | **NEW method** on `UserWriterService` (the class module 3 introduced for `markEmailVerified`; if absent, create it) |
| `SessionService` (`sessions`) | `revokeAllForUser(userId, conn?): Promise<number>` | `reset` (revoke ALL) | **already exists** — reused as-is |
| `SessionService` (`sessions`) | `revokeAllExcept(userId, keepRawToken, conn?): Promise<number>` | `change` (revoke OTHERS) | **NEW method** added this slice |

**Acyclicity.** The new edges are `PasswordManagementService → { PasswordService, UserReaderService,
UserWriterService, SessionService }`. None of those import `PasswordManagementService`, and `PasswordService`
depends only on `env` — so no cycle is introduced. `AuthService` also comes to depend on `PasswordService`
(it delegates its own hashing), which is a leaf and safe.

Reused scaffold (do not reinvent): [`lib/idempotency/idempotency.ts`](../../src/lib/idempotency/idempotency.ts)
(stores only `{statusCode, body}`), [`lib/http/rate-limit.ts`](../../src/lib/http/rate-limit.ts)
(`rateLimit(name, opts)`, fail-open), [`pkg/crypto/token.ts`](../../src/pkg/crypto/token.ts)
(`generateToken`/`hashToken`), [`pkg/utils/time.ts`](../../src/pkg/utils/time.ts) (`addTime`, `isPast`),
[`lib/http/response.ts`](../../src/lib/http/response.ts) (`sendSuccess`), `lib/validation/validate.ts`
(`validateBody`), [`lib/auth/authenticate.ts`](../../src/lib/auth/authenticate.ts) (`authenticate`,
`ACCESS_COOKIE`), [`app/sessions/cookies.ts`](../../src/app/sessions/cookies.ts) (`REFRESH_COOKIE`),
`app/auth/errors.ts` (`InvalidCredentialsError`), `lib/error/AppError.ts`, `lib/di/*`.

---

## 2. Database schema

One new migration, `20260728120004_create_password_resets.ts` — **raw SQL** in `knex.raw` per the
**`write-migration`** skill (schema builder forbidden), append-only, each index commented with the query
path it serves. Columns match [data-model.md](../architecture/data-model.md) `password_resets` exactly.

### `password_resets` (owned by `password-management`)

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL PRIMARY KEY` | Internal PK, never exposed. |
| `user_id` | `BIGINT NOT NULL` | Owner. FK → `users(id)`, `ON DELETE CASCADE`. |
| `token` | `VARCHAR(255) NOT NULL` | SHA-256 hex of the single-use secret (hashed at rest); raw token never stored. |
| `expires_at` | `TIMESTAMPTZ NOT NULL` | Absolute expiry; **no default** (set to `NOW() + PASSWORD_RESET_TTL` in the service). |
| `used_at` | `TIMESTAMPTZ` | Nullable; set when the token is consumed so it cannot be reused. `NULL` ⇒ outstanding. |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | UTC. |

**Constraints & indexes** (each comments the query path it serves, per §7 / the skill):
- `CONSTRAINT fk_password_resets_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`
  — a hard-deleted user cascades their reset rows.
- `CREATE INDEX idx_password_resets_user_id ON password_resets (user_id);` — supports
  `deleteOutstandingForUser` (the forgot-password invalidate step) and **covers the FK** (Postgres does not
  auto-index FKs, §7).
- `CREATE INDEX idx_password_resets_token ON password_resets (token);` — supports the `findByTokenHash`
  equality lookup on the `reset-password` path.

No `updated_at`, no soft-delete, no `revoked_at` — these are ephemeral single-use secrets with no audit
requirement (the table mirrors `email_verifications`). "Invalidate prior token" is a hard `DELETE` of the
user's outstanding (`used_at IS NULL`) rows, not a status flip. Both indexes back every query this module
runs; no further index is needed. Money/`INT` rules are n/a here; the platform conventions
(`TIMESTAMPTZ`, snake_case, named FK + covering index, no default on the critical `expires_at`) all hold.

**Reference migration shape** (raw SQL, matches `20260728120003_create_email_verifications.ts`):

```sql
CREATE TABLE password_resets (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    token VARCHAR(255) NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_password_resets_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
-- Invalidate a user's outstanding resets (forgot) + cover the FK.
CREATE INDEX idx_password_resets_user_id ON password_resets (user_id);
-- Look up a reset by token hash (reset-password path).
CREATE INDEX idx_password_resets_token ON password_resets (token);
```

`down()` is `DROP TABLE IF EXISTS password_resets CASCADE;`.

---

## 3. API contract

Envelope everywhere (§15): success `{ success:true, data, meta? }`, error
`{ success:false, error:{ code, message, correlationId } }`. All three endpoints are state-changing POSTs
and run behind `idempotency({strict:true})` (§10 — `400 IdempotencyKeyRequired` if the header is missing).
None returns a secret in its body (all three → `{message:"ok"}`), so caching/replaying the stored
`{statusCode, body}` is safe — unlike the cookie-minting login/refresh flows exempted by
[ADR 0008](../adr/0008-idempotency-excludes-secret-minting-auth-flows.md). None is a list endpoint, so no
cursor pagination applies.

### 3.1 `POST /auth/forgot-password` — request a password reset
- **Auth:** none. **Middleware order:** `idempotency({strict:true})` → `rateLimit("forgot-password", …)`
  (idempotency first so a cached retry short-circuits before consuming rate-limit budget — matches the
  `auth/register` precedent). **Rate limit:** **5 / hour keyed by IP+email** (lower-cased email), reusing
  the `byIpAndEmail` key helper pattern from `auth/routes.ts`.
- **Request DTO — `ForgotPasswordRequestDto`** (mirrors `EmailRequest`):

  | Field | Rule |
  |---|---|
  | `email` | `@IsEmail()` |

- **Response:** `200` `SuccessMessage` (`{ success:true, data:{ message:"ok" } }`) — **always**, whether or
  not the account exists (no enumeration, decision 6).
- **Status / errors:** `200` ok · `400 ValidationError` (malformed email) · `429 RateLimited` ·
  `400 IdempotencyKeyRequired` (strict idempotency, §10). **Header:** `Idempotency-Key` required.

### 3.2 `POST /auth/reset-password` — reset a password with a token
- **Auth:** none. **Middleware order:** `idempotency({strict:true})` → `rateLimit("reset-password", …)`.
  **Rate limit:** **10 / hour keyed by IP** (`byIp`) — the body carries a token, not an email, so IP is the
  bucket; the 256-bit token already makes brute force infeasible, the limit is a defence-in-depth bound.
- **Request DTO — `ResetPasswordRequestDto`** (mirrors `ResetPasswordRequest`):

  | Field | Rule |
  |---|---|
  | `token` | `@IsString() @IsNotEmpty() @MaxLength(512)` — a single-use password-reset token. |
  | `password` | `@IsString() @MinLength(8) @MaxLength(128)` — the new plaintext password (argon2id-hashed server-side). |

  A malformed body (missing/empty `token`, too-short `password`) is `400 ValidationError`. A well-formed
  but unknown/expired/used token is **not** a validation error — it is `410` (below).
- **Response:** `200` `SuccessMessage` (`{ success:true, data:{ message:"ok" } }`) — password reset; all
  sessions revoked.
- **Status / errors:** `200` ok · `400 ValidationError` · `410 TokenExpiredOrUsed` (unknown, expired, or
  already-used token) · `429 RateLimited` · `400 IdempotencyKeyRequired`. **Header:** `Idempotency-Key`
  required.

### 3.3 `POST /auth/change-password` — change the authenticated user's password
- **Auth:** `authenticate` (cookie access token). **Middleware order:** `authenticate` →
  `idempotency({strict:true})`. **Not rate-limited** (the caller is already authenticated — no
  brute-force/enumeration surface; the contract lists no `429` for this route).
- **Request DTO — `ChangePasswordRequestDto`** (mirrors `ChangePasswordRequest`):

  | Field | Rule |
  |---|---|
  | `currentPassword` | `@IsString() @MinLength(8) @MaxLength(128)` — the caller's current password. |
  | `newPassword` | `@IsString() @MinLength(8) @MaxLength(128)` — the replacement password. |

- **Response:** `200` `SuccessMessage` (`{ success:true, data:{ message:"ok" } }`) — password changed; other
  sessions revoked, the caller's own session retained.
- **Status / errors:** `200` ok · `400 ValidationError` (malformed body) · `401 Unauthenticated` (no/invalid
  access cookie) · `401 InvalidCredentials` (wrong current password) · `400 IdempotencyKeyRequired`. The
  contract folds both 401 causes into one `401` (see [§6](#6-error-codes)). **Header:** `Idempotency-Key`
  required.

---

## 4. Business rules (unit-test each — §12/§13)

1. **Reset token is single-use.** A `password_resets` row whose `used_at` is set cannot be consumed again →
   the second `reset-password` returns `410 TokenExpiredOrUsed`. (Test: reset twice with the same token →
   200 then 410; the password is not changed the second time.)
2. **Reset token expiry → 410.** A token whose `expires_at` is in the past (`isPast`) is rejected with
   `410 TokenExpiredOrUsed`, even if unused; `password_hash` stays unchanged. (Test: seed an expired row →
   reset → 410.)
3. **reset-password revokes ALL sessions (ADR 0002).** On a valid token the service, in ONE trx, sets the
   new hash **and** calls `SessionService.revokeAllForUser(userId, trx)` — every live refresh token for the
   user is revoked. (Test: user with 3 active sessions resets → all 3 `revoked_at` set; `/auth/refresh` with
   any of them → 401.)
4. **reset-password is all-or-nothing.** `markUsed`, `setPasswordHash`, and `revokeAllForUser` run in the
   same `db.transaction()`; if any write throws, the trx rolls back and neither the hash, the `used_at`, nor
   the revocations persist. (Test: force `revokeAllForUser` to throw → the token row's `used_at` and the
   `password_hash` are both rolled back.)
5. **change-password verifies the current password.** A wrong `currentPassword` (argon2 verify → false)
   throws `InvalidCredentialsError` (`401`) and makes no write — no hash change, no session revocation.
   (Test: wrong current → 401; `password_hash` and all sessions unchanged.)
6. **change-password revokes OTHER sessions, keeps the caller's (decision 4).** On success the service, in
   ONE trx, sets the new hash **and** calls `SessionService.revokeAllExcept(userId, callerRawRefreshToken,
   trx)` — every active refresh token except the one whose `token_hash` matches the caller's refresh cookie
   is revoked. (Test: user with 3 sessions changes password from session A → sessions B and C revoked,
   session A still active; `/auth/refresh` with A succeeds, with B/C → 401.)
7. **No enumeration on forgot (decision 6).** `forgot-password` returns the identical `200 SuccessMessage`
   for a non-existent email and for an existing account; no branch changes the status code, body, or timing
   in an observable way. (Test: both inputs → identical 200 body.)
8. **forgot invalidates the prior reset (decision 5).** In one trx, `deleteOutstandingForUser(userId)`
   hard-deletes the user's `used_at IS NULL` rows, then a fresh token is inserted — a single outstanding
   token at all times. After a second forgot, the FIRST raw token no longer matches any row →
   `reset-password` with it returns `410`. (Test: forgot twice, reset with the first token → 410, with the
   second → 200.)
9. **New hash is argon2id, never logged (decision 2 / §13.1).** Both `reset` and `change` store
   `PasswordService.hash(newPassword)` (argon2id over `env.argon2`); the stored value is an
   `$argon2id$…` string, and no log line contains the plaintext or the hash. (Test: after reset, the stored
   `password_hash` verifies against the new password and differs from the old; the logger captured neither
   secret.)
10. **reset-password resolves the user from the token, not from client input.** The target user is
    `row.user_id`; there is no `userId`/email field in `ResetPasswordRequest`. A token for a soft-deleted /
    absent user (defensive) → `410 TokenExpiredOrUsed`. (Test: seed a reset row for a soft-deleted user →
    reset → 410.)
11. **Reset TTL is the module constant.** `forgot` stamps `expires_at = NOW() + PASSWORD_RESET_TTL` where
    `PASSWORD_RESET_TTL = "1h"` (kept as a local constant; promotion to `env` is a documented future
    option — see [§9](#9-open-questions)). (Test: a freshly issued reset expires ~1h out.)
12. **forgot notifications never block or fail the request (§18).** The raw token is handed to a
    fire-and-forget notification seam; if that seam throws, `forgot` still commits its trx and returns
    `200`, and the raw token never enters a log line. (Test: force the notification hook to reject → the
    endpoint still returns `200` and the reset row persists.)
13. **Race-safe consume.** `findByTokenHash` locks the row `FOR UPDATE` inside the reset trx; a second
    concurrent `reset-password` blocks then observes `used_at` set (and the `markUsed WHERE used_at IS NULL`
    guard affects 0 rows) → `410`. (Test: enforced by the row lock + the guard.)

### Transaction ownership (§8)
The **service** owns transactions (`db.transaction()`), commits/rolls back, and passes `conn` down. Every
repository function and every seam takes `conn: Knex = db` so it composes into the caller's trx;
repositories never open their own transaction and never `SELECT *`. argon2 hashing is done **before** or
outside the row lock where cheap, but the reference algorithms below hash inside the trx after validation
for simplicity; holding a `password_resets` row lock across one argon2 hash (~100ms) is acceptable given the
table's negligible contention (a per-user single-use token).

### `forgot` algorithm (deterministic)
1. `validateBody(ForgotPasswordRequestDto, req.body)` → `400 ValidationError` on failure.
2. `user = userReader.findLiveByEmail(email.toLowerCase())`. `null` → return `200 {message:"ok"}` (no-op; no
   enumeration; rule 7).
3. Open `trx`: `deleteOutstandingForUser(user.id, trx)` → mint `raw = generateToken()`,
   `insert({user_id, token: hashToken(raw), expires_at: NOW()+PASSWORD_RESET_TTL}, trx)`; commit (rule 8).
4. Hand `raw` to the fire-and-forget notification seam (never awaited into the response path, never logged;
   rule 12). Return `200 {message:"ok"}`.

### `reset` algorithm (deterministic)
1. `validateBody(ResetPasswordRequestDto, req.body)` → `400 ValidationError` on failure.
2. `hash = hashToken(token)`; open `trx`.
3. `row = findByTokenHash(hash, trx)` (locks `FOR UPDATE`). `null` → rollback, `410 TokenExpiredOrUsed`.
4. `row.usedAt != null` (already consumed) → rollback, `410 TokenExpiredOrUsed`.
5. `isPast(row.expiresAt)` (expired) → rollback, `410 TokenExpiredOrUsed`.
6. `user = userReader.findActiveById(row.userId, trx)`. `null` (soft-deleted/absent) → rollback,
   `410 TokenExpiredOrUsed` (rule 10).
7. `newHash = password.hash(newPassword)`.
8. `markUsed(row.id, trx)` (`WHERE used_at IS NULL` guard).
9. `userWriter.setPasswordHash(user.id, newHash, trx)`.
10. `sessions.revokeAllForUser(user.id, trx)` (rule 3).
11. commit; return `200 {message:"ok"}`. (Rollback on any throw — rule 4.)

### `change` algorithm (deterministic)
1. `authenticate` populates `req.user` (else `401 Unauthenticated`); read `callerRawRefresh` from the
   `REFRESH_COOKIE` (may be `""`).
2. `validateBody(ChangePasswordRequestDto, req.body)` → `400 ValidationError` on failure.
3. `user = userReader.findActiveById(req.user.userId)`. `null` (defensive — a valid JWT implies existence) →
   `401 InvalidCredentials`.
4. `ok = password.verify(user.passwordHash, currentPassword)`. `false` → `401 InvalidCredentials` (rule 5),
   no write.
5. `newHash = password.hash(newPassword)`.
6. Open `trx`: `userWriter.setPasswordHash(user.id, newHash, trx)` →
   `sessions.revokeAllExcept(user.id, callerRawRefresh, trx)`; commit (rule 6).
7. Return `200 {message:"ok"}`. The caller's access cookie stays valid until its short TTL expires (a
   documented, accepted window — the refresh session is retained deliberately so the caller is not logged
   out of the device they are acting from).

---

## 5. Module skeleton (files to create / modify — §5/§17 order)

**Create (in `src/migrations/`):**
```
20260728120004_create_password_resets.ts     # raw SQL table + FK + 2 indexes (per §2); down = DROP TABLE
```

**Create (in `src/app/password-management/`):**
```
entity/password-reset.entity.ts               # plain class, constructor(Partial<PasswordResetEntity>), no DB/decorators
dto/forgot-password-request.dto.ts            # ForgotPasswordRequestDto (mirrors EmailRequest)
dto/reset-password-request.dto.ts             # ResetPasswordRequestDto (token + password)
dto/change-password-request.dto.ts            # ChangePasswordRequestDto (currentPassword + newPassword)
repository/password-reset.repository.ts       # PASSWORD_RESETS_COLUMNS + toEntity; insert / findByTokenHash / markUsed / deleteOutstandingForUser
service/password-management.service.ts        # @injectable(); forgot / reset / change; owns trx; throws AppError
controller/password-management.controller.ts  # @injectable(); arrow methods forgotPassword / resetPassword / changePassword; validate → service → sendSuccess; catch→next
routes.ts                                     # passwordManagementRoutes; wire idempotency / rateLimit / authenticate; mounted under /auth
errors.ts                                     # TokenExpiredOrUsedError (§6)
types.ts                                      # PasswordResetRow (snake_case row) + NewPasswordResetRow + any aliases (§6 — no inline types)
```
All three responses are the plain `{message:"ok"}` via `sendSuccess` — no response DTO class is needed. No
`enums.ts` is required (no enum-like columns in `password_resets`).

**Create (in `src/app/auth/`) — the shared hashing seam (decision 2):**
```
service/password.service.ts                   # @injectable() PasswordService.hash(plain) / verify(hash, plain) over env.argon2 (argon2id)
```

**Create-or-extend (in `src/app/auth/`) — the write seam:**
```
service/user-writer.service.ts                # UserWriterService.setPasswordHash(userId, hash, conn?) — NEW method
                                              #   (class introduced by module 3 for markEmailVerified; if absent, create it)
```

**Modify:**
```
src/app/auth/service/auth.service.ts
    # inject PasswordService; replace inline argon2.hash/verify (register, login, dummyHash) with password.hash/verify.
    #   Behaviour-preserving refactor — the login timing-equalisation dummy hash now calls password.hash.
src/app/auth/service/user-reader.service.ts
    # ensure findLiveByEmail(email, conn?) exists (added by module 3; add if not present, wrapping userRepository.findByEmail)
src/app/auth/repository/user.repository.ts
    # add setPasswordHash(id, hash, conn?) — UPDATE users SET password_hash=?, updated_at=NOW()
    #   WHERE id=? AND deleted_at IS NULL. No SELECT *.
src/app/sessions/service/session.service.ts
    # add revokeAllExcept(userId, keepRawToken, conn?) — hashes keepRawToken, delegates to the repo
src/app/sessions/repository/refresh-token.repository.ts
    # add revokeAllExcept(userId, keepTokenHash, conn?) — UPDATE ... SET revoked_at=NOW()
    #   WHERE user_id=? AND revoked_at IS NULL AND token_hash <> ?. Uses idx_refresh_tokens_user_id.
src/lib/di/tokens.ts
    # add PasswordManagementController, PasswordManagementService, PasswordService (+ UserWriterService if not already)
src/lib/di/container.ts
    # register PasswordManagementController + PasswordManagementService + PasswordService (@injectable singletons)
src/routes.ts
    # mount passwordManagementRoutes under "/auth" (alongside authRoutes / sessionRoutes)
docs/INDEX.md
    # add the password-management module row
docs/service-card.md
    # refresh (3 new endpoints + password_resets table) — flag for hub re-sync; do NOT hand-copy to the hub
```

**Repository surface (`password-reset.repository.ts`):** `PASSWORD_RESETS_COLUMNS` const; private
`toEntity(row)`; `insert(data, conn?)`; `findByTokenHash(tokenHash, conn?)` (projects columns, locks `FOR
UPDATE` when composed into a trx); `markUsed(id, conn?)` (`SET used_at = NOW() WHERE id AND used_at IS
NULL`); `deleteOutstandingForUser(userId, conn?)` (`DELETE WHERE user_id AND used_at IS NULL`). No `SELECT *`.

**Notification hand-off:** the raw reset token is passed to a fire-and-forget notification seam (a minimal
`sendPasswordResetEmail(user, rawToken)` hook, mirroring email-verification). Actual email delivery / the
provider integration is **out of scope** (§18); this slice only ensures the raw token reaches the hook
without blocking or failing the request, and is never logged.

**Rate-limit key helpers:** `routes.ts` declares local `byIp` / `byIpAndEmail` helpers identical to
`auth/routes.ts` (extracting them to a shared `lib/http/` helper is an optional future tidy — see
[§9](#9-open-questions)).

**Tests:**
```
tests/unit/password-management/password-management.service.test.ts   # business rules 1–13 (mock repos, PasswordService, SessionService, seams)
tests/integration/password-management.test.ts                        # register→login→forgot→reset (all sessions dead) + change (others dead, caller alive);
                                                                     #   400/410/401; no-enumeration on forgot; single-use/expiry
```

---

## 6. Error codes

Stable `AppError` instances (name = `code` in the envelope, §15). Only `TokenExpiredOrUsed` is module-local;
the rest are reused from `auth`/`lib`.

| ErrorName (`code`) | HTTP | Source | When |
|---|---|---|---|
| `ValidationError` | 400 | `lib/validation/validate.ts` | Request DTO fails class-validator (malformed email; missing/empty `token`; short/long `password`; missing `currentPassword`/`newPassword`). |
| `IdempotencyKeyRequired` | 400 | `lib/idempotency/idempotency.ts` | `Idempotency-Key` header missing on any of the three strict POSTs. |
| `TokenExpiredOrUsed` | 410 | `app/password-management/errors.ts` | `reset-password`: token unknown, expired, or already used. |
| `Unauthenticated` | 401 | `lib/auth/errors.ts` | `change-password`: missing/invalid access cookie. |
| `InvalidCredentials` | 401 | `app/auth/errors.ts` (reused) | `change-password`: wrong current password (or defensive absent-user). |
| `RateLimited` | 429 | `lib/http/rate-limit.ts` | `forgot-password` / `reset-password` rate limit exceeded. |

Declaration (module-local; wording is stable):
```ts
export const TokenExpiredOrUsedError = new AppError(
    "Reset token is invalid, expired, or already used",
    410,
    "TokenExpiredOrUsed",
);
```

> **Platform-vs-contract notes (not conflicts).** (1) `idempotency({strict:true})` adds a `400
> IdempotencyKeyRequired` that the contract folds into its generic `400` for these routes (§10 is a platform
> behaviour, not enumerated per-op) — matching how the `auth` and `email-verification` specs handle their
> strict POSTs. (2) The contract's single `401` on `change-password` ("Not authenticated, OR current
> password incorrect") maps to two distinct `AppError`s here (`Unauthenticated` vs `InvalidCredentials`),
> both `401`; the envelope's `code` distinguishes them without changing the status. No contract change
> needed.

---

## 7. Security

- **Reset-token hashing at rest.** Only `hashToken(raw)` (SHA-256 hex) is stored in `password_resets.token`;
  the raw token exists only in the email link and is never logged or persisted in the clear
  ([security.md](../architecture/security.md)). Consumption is by exact hash equality on the indexed `token`
  column.
- **Password hashing (argon2id).** Every hash/verify goes through `PasswordService` over the `ARGON2_*` env
  parameters ([ADR 0001](../adr/0001-argon2id-password-hashing.md); bcrypt is a documented fallback only).
  Plaintext passwords and hashes are **never** logged. The new password is validated (`@MinLength(8)
  @MaxLength(128)`) at the DTO boundary before hashing.
- **Single-use + expiring.** Enforced by the `FOR UPDATE` lock + the `markUsed WHERE used_at IS NULL` guard
  + the `isPast(expires_at)` check; `PASSWORD_RESET_TTL = 1h`.
- **A password change kills stale sessions (ADR 0002 — the security-critical half).** `reset-password`
  revokes **ALL** sessions (`revokeAllForUser`); `change-password` revokes **OTHER** sessions
  (`revokeAllExcept`, keeping the caller's), inside the same transaction as the hash write so the
  revocation and the new hash are all-or-nothing. A leaked/old session cannot outlive a password change.
- **No account enumeration.** `forgot-password` returns an identical `200` for every input; existence is not
  branched on in an observable way (timing difference is bounded — the existing-account path does extra DB
  work, but no argon2 hash is on the response-blocking path for `forgot`). `reset-password`'s `410` reveals
  only that a supplied token is unusable, never whether an account exists.
- **Rate limiting (§14).** `forgot-password` (5 / hour per IP+email) and `reset-password` (10 / hour per IP)
  are rate-limited as reset-abuse surfaces, reusing `lib/http/rate-limit.ts` (fail-open on a Redis outage,
  §11). `change-password` is not rate-limited (authenticated, no enumeration surface; the contract lists no
  `429`).
- **Idempotency (§10).** All three POSTs run behind `idempotency({strict:true})`; every response is
  secret-free (`{message:"ok"}`), so caching/replay is safe (contrast the cookie-minting login/refresh flows,
  [ADR 0008](../adr/0008-idempotency-excludes-secret-minting-auth-flows.md)). The middleware persists only
  `{statusCode, body}`, never `Set-Cookie`.
- **RBAC + ownership (§14, deny-by-default).** `forgot`/`reset` are unauthenticated by design (the caller
  holds an email or a token, not a session) and never take a user id from client input — `reset` resolves
  the user from the token row's `user_id`; `forgot` from the submitted email server-side. `change-password`
  requires `authenticate` and acts **only** on `req.user.userId` from the verified JWT — never on a
  client-supplied id; there is no cross-user password path (admin-driven resets are out of scope, §8).
- **Notifications never block a state change (§18).** The raw reset token reaches the async notification hook
  fire-and-forget; its failure is caught and logged **without** the token, and never fails the request.
- Secrets remain `zod`-validated env with no defaults; `helmet` + CORS are applied at the app level
  (bootstrap).

---

## 8. Out of scope (this module)

- **Actually sending the reset email** — async notification service / provider integration is out of scope
  (§18); this module only hands off the raw token without blocking or failing the request.
- **Admin-driven / cross-user password operations** — no endpoint lets one user reset another's password;
  admin account control is the `users` status surface (`PATCH /users/:id/status`), not a password reset.
- **Account status transitions** (`active` / `rejected` / `suspended`) — owned by the `users` admin surface
  and `/internal/users/:id/status` (Integration Cases 1 & 3). Password flows never touch `status`. (A
  `suspended` account can still complete a reset; login remains blocked by the status gate — that is the
  `auth` login rule, not this module's.)
- **Password strength/breach policy beyond length** — only `@MinLength(8) @MaxLength(128)` per the contract;
  zxcvbn/HIBP checks are a documented future option, not this slice.
- **MFA / step-up auth on password change** — not in the MVP (see [ADR 0003](../adr/0003-identity-nfrs-and-token-policy.md)).
- **All `/internal/*` service routes.**

Platform-altitude concerns (NFR/SLO targets, the argon2 capacity budget, deployment topology) live in the
hub and this service's [capacity](../architecture/capacity.md) shard — referenced, not restated.

---

## 9. Open questions

**None blocking.** The brainstorm decisions (1–6) were pre-resolved for the autonomous run and are baked
into §2–§7; the spec is `approved`. Confirmations and non-blocking future options (already resolved in-spec,
listed for the reviewer's eye — not decisions to make):

1. **Confirmed — `PASSWORD_RESET_TTL` stays a `1h` module constant** (mirrors email-verification's `24h`
   constant); promotion to an env var (`PASSWORD_RESET_TTL`, with a `zod` schema entry and no default) is a
   documented **future** option, not required for this slice.
2. **Confirmed — `PasswordService` is extracted from `AuthService` (decision 2)**, and `AuthService` is
   refactored to delegate to it (behaviour-preserving). If a reviewer prefers to leave `AuthService`'s
   argon2 inline and have `PasswordService` be a thin new copy, that is a strictly worse duplication — the
   extraction is the specced path.
3. **Confirmed — `UserWriterService` / `UserReaderService.findLiveByEmail` provenance.** Both are introduced
   by module 3 (email-verification). This module **reuses** them and adds `setPasswordHash`. If module 3 has
   not yet landed at implementation time, this slice creates `UserWriterService` and adds `findLiveByEmail`
   as part of its own work (same signatures) — no conflict either way.
4. **Confirmed — non-blocking tidy.** The `byIp` / `byIpAndEmail` rate-limit key helpers are duplicated
   per-router today (auth, and now password-management). Extracting them to a shared `lib/http/rate-limit`
   helper is an optional future refactor, not required here.

_No contract conflicts found: the contract's `EmailRequest → SuccessMessage` / always-`200` (forgot),
`ResetPasswordRequest → SuccessMessage` / `410` (reset), and `ChangePasswordRequest → SuccessMessage` / `401`
(change) match this spec exactly._

---

## 10. As-built notes

Implemented on 2026-07-28. `npm run typecheck` clean; `npm test` green (13 suites / 164 unit tests, no
regression across auth / sessions / email-verification).

**Built exactly to §2–§7, with these confirmations:**

- **Migration** `src/migrations/20260728120004_create_password_resets.ts` — raw SQL, table + named FK
  (`fk_password_resets_user_id`, `ON DELETE CASCADE`) + two commented indexes (`idx_password_resets_user_id`,
  `idx_password_resets_token`). `down` = `DROP TABLE IF EXISTS … CASCADE`.
- **Shared hashing seam** — `PasswordService` (`src/app/auth/service/password.service.ts`,
  `hash(plain) / verify(hash, plain)`) extracted from `AuthService`, which now injects it (4th ctor arg) and
  delegates register hashing, login verify, and the timing-equalisation dummy hash. Behaviour-preserving:
  `verify` folds the prior `.catch(() => false)` inside the seam. `auth.service.test.ts` updated to inject the
  real `PasswordService` (a thin wrapper over the still-mocked argon2), so every argon2 assertion stayed valid.
- **Write seam** — `userRepository.setPasswordHash(id, hash, conn?)` (`UPDATE … SET password_hash, updated_at
  WHERE id AND deleted_at IS NULL`) + `UserWriterService.setPasswordHash(userId, hash, conn?)`.
- **Session seam** — `refreshTokenRepository.revokeAllExcept(userId, keepTokenHash, conn?)` (`… WHERE user_id
  AND revoked_at IS NULL AND token_hash <> ?`) + `SessionService.revokeAllExcept(userId, keepRawToken, conn?)`
  (hashes the raw token; a blank keep-token revokes every session, fail-safe).
- **Module** — entity, 3 DTOs, repository (`insert / findByTokenHash [FOR UPDATE in-trx] / markUsed /
  deleteOutstandingForUser`, `PASSWORD_RESETS_COLUMNS`, no `SELECT *`), service
  (`forgot / reset / change`, service-owned trx via `inTransaction`, `PASSWORD_RESET_TTL = "1h"`), controller,
  routes, `errors.ts` (`TokenExpiredOrUsedError` 410), `types.ts`, and a fire-and-forget
  `sendPasswordResetEmail` notifier stub. DI tokens + container registrations added; mounted under `/auth` in
  `src/routes.ts`.

**Tests.** Unit `tests/unit/password-management/password-management.service.test.ts` (rules 1–13) +
`…/password-management.validation.test.ts` (DTO boundary). Integration
`tests/integration/password-management.test.ts` written against the real wiring (mock only the notifier);
run with `docker compose up -d postgres redis && npm run migrate && npm run test:integration`.

**No deviations from the spec.** Docs flagged in §5 for a later pass (`docs/INDEX.md`, `docs/service-card.md`)
were intentionally left for the final docs step, not touched here.
</content>
</invoke>
