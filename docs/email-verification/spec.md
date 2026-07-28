---
title: "Email Verification — Spec"
owner: identity-team
service: identity-service
module: email-verification
status: approved
diataxis: reference
last_verified: 2026-07-28
tags: [email-verification, spec, module, user-story-1]
related: [brainstorm, security, data-model, api, 0008-idempotency-excludes-secret-minting-auth-flows]
---

# Email Verification — Spec

**User Story 1 — "Self-Service Identity Lifecycle", module 3 of 4.** Owns the `email_verifications`
table and the verify / resend surface. The issuance primitive `EmailVerificationService.issue(userId, conn?)`
already exists (built as an `auth` seam and called transactionally by `register`). This slice adds
**consumption** (`POST /auth/verify-email`) and **re-issue** (`POST /auth/resend-verification`), plus the
async notification hand-off.

> **Source of truth.** This spec MIRRORS [`contracts/openapi.yaml`](../../contracts/openapi.yaml)
> (tag `auth`: `POST /auth/verify-email`, `POST /auth/resend-verification`). Where prose and contract
> disagree, **the contract wins** — such conflicts are listed under [Open Questions](#9-open-questions)
> rather than silently resolved.
>
> **Doc altitude (hub [ADR 0004](../../../vcare-hub/adr/0004-doc-altitude-split.md)).** This is a
> SCOPED service doc — only Identity's own email-verification internals. Platform-altitude context
> (NFR/SLO, capacity, deployment) lives in the hub and is linked, never copied.
>
> **Status is `approved`** — the brainstorm decisions were pre-resolved for the autonomous run; no
> blocking Open Questions remain. Ready for Implementation.

---

## 1. Overview

### What the module owns
The two user-facing email-verification endpoints and the `email_verifications` table (migration
[`20260728120003_create_email_verifications.ts`](../../src/migrations/20260728120003_create_email_verifications.ts)
already shipped in the `auth` slice, per auth spec decision #4):

| Endpoint | Job | Auth |
|---|---|---|
| `POST /auth/verify-email` | Consume a single-use token → set `email_verifications.verified_at` **and** `users.email_verified_at` in one transaction. Never changes `status`. | none (token in body) |
| `POST /auth/resend-verification` | Invalidate the user's prior outstanding token, mint a fresh one, hand the raw token to the (async) notification path. **No account enumeration** — always `200`. | none (email in body) |

### Key principles
- **Tokens hashed at rest.** `email_verifications.token` stores the SHA-256 hex of the secret
  ([`pkg/crypto/token.ts`](../../src/pkg/crypto/token.ts) `hashToken`); the raw token travels only in the
  user's email link and is **never** logged or persisted. ([security.md](../architecture/security.md))
- **Single-use + expiring.** A token is valid once, before `expires_at`; a second use or an expired token
  is `410 TokenExpiredOrUsed`.
- **Verification ≠ activation (decision 3).** `verify-email` sets only `users.email_verified_at`; it never
  auto-transitions `status`. A `pending` doctor stays `pending` until Care flips them to `active` via
  `PATCH /internal/users/:id/status` (Integration Case 1). Verifying the mailbox and unlocking the account
  are deliberately separate concerns.
- **No enumeration (decision 5).** `resend-verification` always returns `200 SuccessMessage` whether or not
  the email exists or is already verified; it is rate-limited (email-bombing surface, §14).
- **Notifications never block (§18).** `issue` / `resend` return the raw token to a fire-and-forget
  notification hand-off; a send failure must not fail the request.
- **Cross-module access via services, never repositories (§5).** Reading a user (by email for `resend`, by
  id for `verify`) and writing `users.email_verified_at` go through `auth`-owned service seams, never a
  cross-module repository import.

### Dependencies on other modules (the user read/write seam)
`email-verification` must read and write the `users` table, which is **owned by `auth`**. To honour §5 and
avoid a DI cycle it uses two narrow `auth`-owned seams (both `conn`-composable):

| Seam (owner) | Signature | Used by | Change in this slice |
|---|---|---|---|
| `UserReaderService` (`auth`) | `findActiveById(id, conn?): Promise<UserEntity \| null>` | `verify` (load the token's user) | **already exists** — reused as-is |
| `UserReaderService` (`auth`) | `findLiveByEmail(email, conn?): Promise<UserEntity \| null>` | `resend` (resolve the account) | **NEW method** added this slice (wraps `userRepository.findByEmail`) |
| `UserWriterService` (`auth`) | `markEmailVerified(userId, conn?): Promise<void>` | `verify` (set `email_verified_at`) | **NEW seam class** added this slice (wraps a new `userRepository.markEmailVerified`) |

**Seam decision (recommended and specced): a new `UserWriterService.markEmailVerified(userId, conn)` in
`app/auth/`, mirroring `UserReaderService`.** This keeps the `users` table owned by `auth`, mirrors the
existing reader seam, and keeps the dependency graph acyclic:
`AuthService → EmailVerificationService → { UserReaderService, UserWriterService } → userRepository`.
There is no back-edge (neither reader nor writer imports `EmailVerificationService`), so no cycle. This is
strictly cleaner than reaching into `auth`'s repository from `email-verification` (§5 forbids it) or
letting `email-verification` own a write to a table it does not own.

Reused scaffold (do not reinvent): [`lib/idempotency/idempotency.ts`](../../src/lib/idempotency/idempotency.ts)
(stores only `{statusCode, body}`), [`lib/http/rate-limit.ts`](../../src/lib/http/rate-limit.ts)
(`rateLimit(name, opts)`, fail-open), [`pkg/crypto/token.ts`](../../src/pkg/crypto/token.ts)
(`generateToken`/`hashToken`), [`pkg/utils/time.ts`](../../src/pkg/utils/time.ts) (`addTime`, `isPast`),
[`lib/http/response.ts`](../../src/lib/http/response.ts) (`sendSuccess`), `lib/validation/validate.ts`
(`validateBody`), `app/auth/dto/user-response.dto.ts` (`UserResponseDto`), `lib/error/AppError.ts`,
`lib/di/*`.

---

## 2. Database schema

No migration is added by this slice — the `email_verifications` table already exists (shipped in the
`auth` slice; raw SQL per the **`write-migration`** skill). Columns match
[data-model.md](../architecture/data-model.md). Restated here as the surface this module operates on:

### `email_verifications` (owned by `email-verification`)

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL PRIMARY KEY` | Internal PK. |
| `user_id` | `BIGINT NOT NULL` | Owner. |
| `token` | `VARCHAR(255) NOT NULL` | SHA-256 hex of the single-use secret (hashed at rest); raw token never stored. |
| `expires_at` | `TIMESTAMPTZ NOT NULL` | Absolute expiry; no default (set to `NOW() + EMAIL_VERIFICATION_TTL`). |
| `verified_at` | `TIMESTAMPTZ` | Nullable; set when the token is consumed. `NULL` ⇒ outstanding. |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | |

Constraints & indexes (already present — each already comments the query path it serves):
- `CONSTRAINT fk_email_verifications_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`
  — a hard-deleted user cascades their token rows.
- `CREATE INDEX idx_email_verifications_user_id ON email_verifications (user_id);` — supports
  `deleteOutstandingForUser` (resend) and covers the FK.
- `CREATE INDEX idx_email_verifications_token ON email_verifications (token);` — supports the
  `findByTokenHash` equality lookup on the `verify-email` path.

**No schema change is required.** The "invalidate prior token" rule (decision 1) is implemented by a
hard `DELETE` of the user's outstanding (`verified_at IS NULL`) rows — the table intentionally has no
`revoked_at`/`superseded_at` column (these are ephemeral secrets with no audit requirement), so deleting
them is the clean way to guarantee a single outstanding token. Both existing indexes already back every
query this module runs; no new index is needed (flagged in [§9](#9-open-questions) as a confirmation, not
an open question).

---

## 3. API contract

Envelope everywhere (§15): success `{ success:true, data, meta? }`, error
`{ success:false, error:{ code, message, correlationId } }`. Both endpoints are state-changing POSTs and
run behind `idempotency({strict:true})` (§10 — `400 IdempotencyKeyRequired` if the header is missing).
Neither returns a secret in its body (`verify-email` → `UserResponse`, `resend` → `{message:"ok"}`), so
caching/replaying the response is safe — unlike the cookie-minting login/refresh flows exempted by
[ADR 0008](../adr/0008-idempotency-excludes-secret-minting-auth-flows.md). Neither is a list endpoint, so
no cursor pagination applies.

### 3.1 `POST /auth/verify-email` — consume a verification token
- **Auth:** none. **Middleware:** `idempotency({strict:true})` only. **Not rate-limited:** tokens carry
  256 bits of entropy (`generateToken()` → 32 random bytes), so brute-forcing is infeasible and the
  contract lists no `429` for this route.
- **Request DTO — `VerifyEmailRequestDto`** (mirrors `TokenRequest`):

  | Field | Rule |
  |---|---|
  | `token` | `@IsString() @IsNotEmpty() @MaxLength(512)` — a single-use email-verification token. |

  An empty/non-string body fails validation → `400 ValidationError` (this is the "malformed" case). A
  well-formed but unknown/expired/consumed token is **not** a validation error — it is `410` (see below).
- **Response:** `200` `UserResponse` (`{ success:true, data: User }`) — the verified user's public profile
  (with `emailVerifiedAt` now set), mapped via the reused `UserResponseDto.from(entity)`.
- **Status / errors:** `200` verified · `400 ValidationError` (malformed body / missing token) ·
  `410 TokenExpiredOrUsed` (unknown, expired, or already-consumed token) · `400 IdempotencyKeyRequired`
  (strict idempotency, §10). **Header:** `Idempotency-Key` required.

### 3.2 `POST /auth/resend-verification` — re-issue a verification token
- **Auth:** none. **Middleware:** `idempotency({strict:true})` → `rateLimit("resend-verification", …)`
  (idempotency first so a cached retry short-circuits before consuming rate-limit budget — matches the
  `auth/register` precedent). Rate-limit values: **5 / hour keyed by IP+email** (lower-cased email), reusing
  the same limiter and `byIpAndEmail` key helper as the reset/forgot surfaces.
- **Request DTO — `ResendVerificationRequestDto`** (mirrors `EmailRequest`):

  | Field | Rule |
  |---|---|
  | `email` | `@IsEmail()` |

- **Response:** `200` `SuccessMessage` (`{ success:true, data:{ message:"ok" } }`) — **always**, whether or
  not the account exists or is already verified (no enumeration, decision 5).
- **Status / errors:** `200` ok · `400 ValidationError` (malformed email) · `429 RateLimited` ·
  `400 IdempotencyKeyRequired` (strict idempotency, §10). **Header:** `Idempotency-Key` required.

---

## 4. Business rules (unit-test each — §12/§13)

1. **Single-use.** A token whose row already has `verified_at` set cannot be consumed again → the second
   `verify-email` returns `410 TokenExpiredOrUsed`. (Test: verify twice with the same token → 200 then 410.)
2. **Expiry → 410.** A token whose `expires_at` is in the past (via `isPast`) is rejected with
   `410 TokenExpiredOrUsed`, even if unconsumed. (Test: seed an expired row → verify → 410; `email_verified_at`
   stays `NULL`.)
3. **Verify sets both timestamps atomically.** On a valid token the service opens `trx = db.transaction()`,
   sets `email_verifications.verified_at = NOW()` **and** `users.email_verified_at = NOW()` in the **same**
   trx, then commits. If either write throws, the whole trx rolls back and neither timestamp is set. (Test:
   force the user write to throw → the token row's `verified_at` is also rolled back.)
4. **Never touches `status`.** `verify-email` sets only `email_verified_at`; `users.status` is unchanged
   (`pending` stays `pending`). Status transitions are owned by admin/Care (Integration Case 1). (Test: a
   `pending` user who verifies is still `pending`, with `email_verified_at` set.)
5. **Already-verified user → 200 (benign, decision 4).** If the token is valid (unconsumed, non-expired)
   but the user's `email_verified_at` is **already** set, the service consumes the token (idempotent
   hygiene) and returns `200 UserResponse` **without** re-writing the user — no error. (Test: verify a
   fresh token for an already-verified user → 200, `email_verified_at` unchanged.)
6. **Concurrent/duplicate consume is race-safe.** `findByTokenHash` locks the row `FOR UPDATE` inside the
   trx; a second concurrent `verify` blocks then observes `verified_at` set → `410`. (Test: this is enforced
   by the row lock + the `markVerified` `WHERE verified_at IS NULL` guard.)
7. **Resend invalidates the prior token (decision 1).** In one trx, `deleteOutstandingForUser(userId)`
   hard-deletes the user's `verified_at IS NULL` rows, then `issue(userId, trx)` inserts exactly one fresh
   token. After resend, the OLD raw token no longer matches any row → `verify-email` with it returns `410`.
   (Test: resend, then verify with the pre-resend token → 410; verify with the new token → 200.)
8. **No enumeration on resend (decision 5).** `resend-verification` returns the identical `200 SuccessMessage`
   for: a non-existent email, an unverified account (token issued), and an already-verified account (no token
   issued). No branch changes the status code, body, or timing in an observable way. (Test: all three inputs
   → identical 200 body.)
9. **Resend for an already-verified account issues no token.** When `user.emailVerifiedAt` is set, `resend`
   returns `200` but performs **no** delete and **no** insert. (Test: resend for a verified user → row count
   in `email_verifications` unchanged.)
10. **TTL is the module constant.** `issue` stamps `expires_at = NOW() + EMAIL_VERIFICATION_TTL` where
    `EMAIL_VERIFICATION_TTL = "24h"` (decision 2 — kept as a local constant; promotion to `env` is a
    documented future option). (Test: a freshly issued token expires ~24h out.)
11. **Raw token is never logged or persisted in the clear.** Only `hashToken(raw)` is stored; the raw token
    is returned to the notification hand-off and never enters a log line. (Test: issuing/resending logs
    nothing containing the raw token; the stored `token` column equals the SHA-256 hex.)
12. **Notifications never block or fail the request (§18).** The raw token is handed to a fire-and-forget
    notification seam; if that seam throws, `resend` still commits its trx and returns `200`. (Test: force
    the notification hand-off to reject → the endpoint still returns `200` and the token row persists.)

### Transaction ownership (§8)
The **service** owns transactions (`db.transaction()`), commits/rolls back, and passes `conn` down. Every
repository function and every seam takes `conn: Knex = db` so it composes into the caller's trx;
repositories never open their own transaction and never `SELECT *`.

### Verify algorithm (deterministic)
1. `validateBody(VerifyEmailRequestDto, req.body)` → `400 ValidationError` on failure (malformed).
2. `hash = hashToken(token)`; open `trx`.
3. `row = findByTokenHash(hash, trx)` (locks `FOR UPDATE`). `null` → rollback, `410 TokenExpiredOrUsed`.
4. `row.verifiedAt != null` (already consumed) → rollback, `410 TokenExpiredOrUsed`.
5. `isPast(row.expiresAt)` (expired) → rollback, `410 TokenExpiredOrUsed`.
6. `user = userReader.findActiveById(row.userId, trx)`. `null` (soft-deleted/absent — defensive) → rollback,
   `410 TokenExpiredOrUsed`.
7. `markVerified(row.id, trx)` (consume; `WHERE verified_at IS NULL` guard).
8. If `user.emailVerifiedAt` already set → commit, return `200 UserResponse(user)` (benign no-op; rule 5).
   Else `userWriter.markEmailVerified(user.id, trx)` → commit, return `200 UserResponse(updated user)`.

### Resend algorithm (deterministic)
1. `validateBody(ResendVerificationRequestDto, req.body)` → `400 ValidationError` on failure.
2. `user = userReader.findLiveByEmail(email)`. `null` → return `200 {message:"ok"}` (no-op; rule 8).
3. `user.emailVerifiedAt` set → return `200 {message:"ok"}` (no token; rules 8/9).
4. Else open `trx`: `deleteOutstandingForUser(user.id, trx)` → `issued = issue(user.id, trx)`; commit.
5. Hand `issued.rawToken` to the fire-and-forget notification seam (never awaited into the response path,
   never logged). Return `200 {message:"ok"}`.

---

## 5. Module skeleton (files to create / modify — §5/§17 order)

**Create (in `src/app/email-verification/`):**
```
entity/email-verification.entity.ts          # plain class, constructor(Partial<EmailVerificationEntity>), no DB/decorators
dto/verify-email-request.dto.ts              # VerifyEmailRequestDto (mirrors TokenRequest)
dto/resend-verification-request.dto.ts       # ResendVerificationRequestDto (mirrors EmailRequest)
controller/email-verification.controller.ts  # @injectable(); arrow methods verifyEmail / resendVerification; validate → service → DTO → sendSuccess; catch→next
routes.ts                                    # emailVerificationRoutes; wire idempotency / rateLimit to controller; mounted under /auth
errors.ts                                    # TokenExpiredOrUsedError (§6)
```
Response DTO is **reused**: `app/auth/dto/user-response.dto.ts` `UserResponseDto.from(entity)` for the
`verify-email` `200`. `resend` returns the plain `{message:"ok"}` via `sendSuccess`.

**Create (in `src/app/auth/`) — the write seam:**
```
service/user-writer.service.ts               # @injectable() UserWriterService.markEmailVerified(userId, conn?)
```

**Modify:**
```
src/app/email-verification/repository/email-verification.repository.ts
    # add EMAIL_VERIFICATIONS_COLUMNS const + private toEntity(row); add findByTokenHash (FOR UPDATE),
    #   markVerified(id) (WHERE verified_at IS NULL), deleteOutstandingForUser(userId) (WHERE verified_at IS NULL);
    #   keep insert. No SELECT *.
src/app/email-verification/service/email-verification.service.ts
    # inject UserReaderService + UserWriterService; add verify(rawToken) and resend(email); keep issue;
    #   promote the local VERIFICATION_TTL to the named module constant EMAIL_VERIFICATION_TTL.
src/app/email-verification/types.ts
    # add EmailVerificationRow (snake_case row) + any module type aliases (§6 — no inline types)
src/app/auth/service/user-reader.service.ts  # add findLiveByEmail(email, conn?) wrapping userRepository.findByEmail
src/app/auth/repository/user.repository.ts   # add markEmailVerified(id, conn?) — UPDATE ... SET email_verified_at=NOW(), updated_at=NOW() WHERE id AND email_verified_at IS NULL AND deleted_at IS NULL
src/lib/di/tokens.ts                         # add EmailVerificationController, UserWriterService
src/lib/di/container.ts                      # register EmailVerificationController + UserWriterService (@injectable singletons)
src/routes.ts                                # mount emailVerificationRoutes under "/auth" (alongside authRoutes)
docs/INDEX.md                                # add the email-verification module row
docs/service-card.md                         # refresh if the endpoint/dep summary changed (flag, do not hand-copy to hub)
```

**Repository surface (`email-verification.repository.ts`):** `EMAIL_VERIFICATIONS_COLUMNS` const; private
`toEntity(row)`; `insert(data, conn?)` (existing), `findByTokenHash(tokenHash, conn?)` (projects columns,
locks `FOR UPDATE` when composed into a trx), `markVerified(id, conn?)` (`SET verified_at = NOW() WHERE id
AND verified_at IS NULL`), `deleteOutstandingForUser(userId, conn?)` (`DELETE WHERE user_id AND verified_at
IS NULL`). No `SELECT *`.

**Notification hand-off:** the raw token is passed to a fire-and-forget notification seam (a minimal
`sendVerificationEmail(user, rawToken)` hook). Actual email delivery / the provider integration is **out of
scope** (§18); this slice only ensures the raw token reaches the hook without blocking or failing the
request, and is never logged.

**Tests:**
```
tests/unit/email-verification/email-verification.service.test.ts   # business rules 1–12
tests/integration/email-verification.test.ts                       # register→resend→verify happy path + 400/410; no-enumeration; already-verified→200
```

---

## 6. Error codes

Stable `AppError` instances (name = `code` in the envelope, §15). Only `TokenExpiredOrUsed` is module-local;
the rest are reused from `lib/*`.

| ErrorName (`code`) | HTTP | Source | When |
|---|---|---|---|
| `ValidationError` | 400 | `lib/validation/validate.ts` | Request DTO fails class-validator (missing/empty `token`, malformed `email`). |
| `IdempotencyKeyRequired` | 400 | `lib/idempotency/idempotency.ts` | `Idempotency-Key` header missing on either strict POST. |
| `TokenExpiredOrUsed` | 410 | `app/email-verification/errors.ts` | `verify-email`: token unknown, expired, or already consumed. |
| `RateLimited` | 429 | `lib/http/rate-limit.ts` | `resend-verification` rate limit exceeded. |

Declaration (wording is stable):
```ts
export const TokenExpiredOrUsedError = new AppError(
    "Verification token is invalid, expired, or already used",
    410,
    "TokenExpiredOrUsed",
);
```

> **Platform-vs-contract note (not a conflict).** `idempotency({strict:true})` adds a `400
> IdempotencyKeyRequired` that the contract folds into its generic `400` for these routes (§10 is a
> platform behaviour, not enumerated per-op). This matches how the `auth` spec already handles its strict
> POSTs — no contract change is needed.

---

## 7. Security

- **Token hashing at rest.** Only `hashToken(raw)` (SHA-256 hex) is stored in `email_verifications.token`;
  the raw token exists only in the email link and is never logged or persisted in the clear
  ([security.md](../architecture/security.md)). Verification is by exact hash equality on the indexed
  `token` column.
- **Single-use + expiring.** Enforced by the `FOR UPDATE` lock + the `markVerified` `WHERE verified_at IS
  NULL` guard and the `expires_at` check; `EMAIL_VERIFICATION_TTL = 24h`.
- **No account enumeration.** `resend-verification` returns an identical `200` for every input; timing is
  not branched on account existence in an observable way. `verify-email`'s `410` reveals only that a
  supplied token is not usable, not whether any account exists.
- **Rate limiting (§14).** `resend-verification` is rate-limited (5 / hour per IP+email) as an
  email-bombing / abuse surface, reusing `lib/http/rate-limit.ts` (fail-open on Redis outage).
  `verify-email` is not rate-limited (256-bit token entropy makes brute force infeasible; the contract
  lists no `429`).
- **Idempotency (§10).** Both POSTs run behind `idempotency({strict:true})`; both responses are secret-free,
  so caching/replay is safe (contrast the cookie-minting login/refresh flows, [ADR 0008](../adr/0008-idempotency-excludes-secret-minting-auth-flows.md)).
  The middleware persists only `{statusCode, body}`, never `Set-Cookie`.
- **No auth / no RBAC.** Both endpoints are unauthenticated by design (the caller holds a token or an email,
  not a session). No user id is ever taken from client input — `verify` resolves the user from the token
  row's `user_id`; `resend` resolves from the submitted email server-side.
- **Notifications never block a state change (§18).** The raw token reaches the async notification hook
  fire-and-forget; its failure is caught and logged **without** the token, and never fails the request.
- Secrets remain `zod`-validated env with no defaults; `helmet` + CORS are applied at the app level
  (bootstrap).

---

## 8. Out of scope (this module)

- **Register-time issuance** — already built as the `auth` seam (`EmailVerificationService.issue`), called
  in the register trx; this slice only adds `verify` / `resend` on the same table.
- **Account status transitions** (`active` / `rejected` / `suspended`) — owned by the `users` admin surface
  and `/internal/users/:id/status` (Integration Cases 1 & 3). `verify-email` never touches `status`.
- **Password flows** (`forgot-password` / `reset-password` / `change-password`) — password-management module
  (module 4).
- **Actually sending the verification email** — async notification service / provider integration is out of
  scope (§18); this module only hands off the raw token.
- **All `/internal/*` service routes.**

Platform-altitude concerns (NFR/SLO targets, capacity/argon2 budget, deployment topology) live in the hub
and this service's [capacity](../architecture/capacity.md) shard — referenced, not restated.

---

## 9. Open questions

**None blocking.** The brainstorm decisions (1–5) were pre-resolved for the autonomous run and are baked
into §3–§7; the spec is `approved`. Two confirmations (already resolved in-spec, listed for the reviewer's
eye — not decisions to make):

1. **Confirmed — no schema change / no new index.** "Invalidate prior token" is a hard `DELETE` of
   `verified_at IS NULL` rows (decision 1); the existing `idx_email_verifications_user_id` and
   `idx_email_verifications_token` back every query. No migration is added.
2. **Confirmed — `EMAIL_VERIFICATION_TTL` stays a `24h` module constant** (decision 2); promotion to an env
   var (`EMAIL_VERIFICATION_TTL`, with a `zod` schema entry and no default) is a documented **future**
   option, not required for this slice.

_No contract conflicts found: the contract's `TokenRequest → UserResponse` / `410` (verify) and
`EmailRequest → SuccessMessage` / `429` (resend) match this spec exactly._

---

## 10. As-built notes

_Implemented 2026-07-28. `npm run typecheck` clean; `npm test` green (9 suites / 98 tests) — no auth/sessions
regression. Module tests are handed to `/write-tests` (next phase)._

**Built exactly as specced.** Files created — `app/email-verification/`: `entity/email-verification.entity.ts`,
`dto/verify-email-request.dto.ts`, `dto/resend-verification-request.dto.ts`,
`controller/email-verification.controller.ts`, `routes.ts`, `errors.ts`
(`TokenExpiredOrUsedError`, 410), `notification/verification-email.notifier.ts` (fire-and-forget stub).
Write seam `app/auth/service/user-writer.service.ts` (`UserWriterService.markEmailVerified`). Modified:
repository (`EMAIL_VERIFICATIONS_COLUMNS` + `toEntity` + `findByTokenHash` [FOR UPDATE] / `markVerified` /
`deleteOutstandingForUser`), service (`verify`/`resend` + `EMAIL_VERIFICATION_TTL="24h"`; injects
`UserReaderService`+`UserWriterService`+`Db`), `types.ts` (`EmailVerificationRow`),
`user-reader.service.ts` (`findLiveByEmail`), `user.repository.ts` (`markEmailVerified`), DI
`tokens.ts`/`container.ts` (`EmailVerificationController`, `UserWriterService`), `src/routes.ts`
(mount under `/auth`).

**Notes / minor deviations:**
- **`verify` re-reads the user in-trx** after `markEmailVerified` so the `200 UserResponse` reflects the
  freshly-set `emailVerifiedAt`. The seam stays `markEmailVerified(...): Promise<void>` as specced (§1
  seam table); the extra in-trx read is the clean way to return an up-to-date entity without widening the
  seam. Benign already-verified path skips both the write and the re-read (rule 5).
- **`findByTokenHash` applies `FOR UPDATE` only inside a transaction** (`conn.isTransaction`); the verify
  path always composes it into the service-owned trx, so the row lock (rule 6) is always taken in practice.
- **`verify(rawToken, conn?)` / `resend(email, conn?)` take an optional `conn`**: when supplied the caller
  owns the trx, otherwise the service opens/commits/rolls back its own via a private `inTransaction` helper
  (§8). Controller calls without `conn`.
- **Notification hand-off is a no-op stub** (`sendVerificationEmail`) — provider integration is out of scope
  (§18). It is invoked fire-and-forget with `void … .catch()`, logging failures WITHOUT the token (rule 12).
- Docs deferred to the final docs pass: `docs/INDEX.md` / `service-card.md` intentionally not touched here.
