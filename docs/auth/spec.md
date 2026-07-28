---
title: "Auth — Spec"
owner: identity-team
service: identity-service
module: auth
status: approved
diataxis: reference
last_verified: 2026-07-28
tags: [auth, spec, module, user-story-1]
related: [brainstorm, sessions-tokens, security, data-model, api, 0008-idempotency-excludes-secret-minting-auth-flows]
---

# Auth — Spec

**User Story 1 — "Self-Service Identity Lifecycle", module 1 of 4.** The foundation module: account
creation, credential verification, and access-token issuance. It ships the `users` table and the first
executable domain code in the service beyond scaffold.

> **Source of truth.** This spec MIRRORS [`contracts/openapi.yaml`](../../contracts/openapi.yaml)
> (tag `auth`). Where prose and contract disagree, **the contract wins** — such conflicts are listed
> under [Open Questions](#open-questions) rather than silently resolved.
>
> **Doc altitude (hub [ADR 0004](../../../vcare-hub/adr/0004-doc-altitude-split.md)).** This is a
> SCOPED service doc. Platform-altitude context (NFR/SLO, capacity model, deployment topology) lives in
> the hub and is linked, never copied.
>
> **Status is `approved`** — all four Open Questions were resolved by the product owner on 2026-07-28
> (see [§9](#9-open-questions-resolved)). Ready for Implementation.

---

## 1. Overview

### What the module owns
The five user-facing `auth` endpoints and the `users` table:

| Endpoint | Job |
|---|---|
| `POST /auth/register` | Create a `pending` account (argon2id hash) **and** issue an email-verification token, transactionally. |
| `POST /auth/login` | Verify credentials, set the httpOnly access cookie, issue the first rotating refresh cookie. |
| `POST /auth/logout` | Revoke the current session's refresh token and clear both cookies. |
| `GET /auth/me` | Return the caller's own public profile. |
| `PATCH /auth/me` | Partial self-update (never role, status, email, or verification). |

### Key principles
- **argon2id** for password hashing; params from `env.argon2`. Plaintext and hash are never logged or
  returned. ([security.md](../architecture/security.md), ADR 0001)
- **Stateless RS256 access token** in an httpOnly cookie; carries `user_id, role, status` so Care
  authorizes locally. ([sessions-tokens.md](../architecture/sessions-tokens.md))
- **One error envelope** (§15). Login is non-enumerating and timing-safe.
- **Cross-module writes go through services, never another module's repository** (§5). Register and
  login reach the `email_verifications` and `refresh_tokens` tables only via the minimal seams below.

### Dependencies on other modules (minimal seams built in this slice)
This module is the foundation, so it stands up two **minimal issuance primitives** that later modules
extend. Both are called **inside the caller's transaction** (`conn: Knex`):

| Seam (owner module) | Signature | Used by | Later extended with |
|---|---|---|---|
| `EmailVerificationService.issue` (module 3, `email-verification`) | `issue(userId: number, conn?: Knex): Promise<IssuedToken>` | `auth.register` | verify / resend on the same table |
| `SessionService.issue` (module 2, `sessions`) | `issue(userId: number, deviceInfo: string \| null, conn?: Knex): Promise<IssuedSession>` | `auth.login` | rotation, reuse detection |
| `SessionService.revokeCurrent` (module 2, `sessions`) | `revokeCurrent(rawRefreshToken: string, conn?: Knex): Promise<void>` | `auth.logout` | revoke-all, family revoke |

`IssuedToken = { rawToken: string; expiresAt: Date }`; `IssuedSession = { rawToken: string; expiresAt: Date }`.
The seams live in their owning modules' folders (`app/email-verification/`, `app/sessions/`) so
ownership is correct from day one; this slice implements only the `issue`/`revokeCurrent` primitives
there, not the full modules.

Reused scaffold (do not reinvent): `lib/auth/authenticate.ts` (`ACCESS_COOKIE`, `req.user`),
`lib/auth/errors.ts`, `lib/config/env.ts` (`env.jwt` / `env.argon2` / `env.cookie`),
`lib/utils/cookie.ts` (`setAuthCookie` / `clearAuthCookie`), `lib/http/response.ts` (`sendSuccess`),
`lib/validation/validate.ts` (`validateBody`), `lib/idempotency/idempotency.ts`,
`lib/error/AppError.ts`, `pkg/utils/time.ts` (`toMs`, `addTime`), `lib/di/*`.

---

## 2. Database schema

Three migrations ship in this slice (raw SQL per the **`write-migration`** skill; append-only;
`TIMESTAMPTZ` UTC; named FKs + covering indexes; each index commented with the query path). Columns
match [data-model.md](../architecture/data-model.md) column-for-column. `pgcrypto` (for
`gen_random_uuid()`) is already enabled by `20260723000000_enable_extensions`.

### 2.1 `users` (owned by `auth`)

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL PRIMARY KEY` | Internal PK. |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | External identifier. |
| `email` | `VARCHAR(255) NOT NULL` | Login identity; unique among live rows. |
| `phone` | `VARCHAR(32)` | Nullable. |
| `password_hash` | `VARCHAR(255) NOT NULL` | argon2id. Never logged or returned. |
| `full_name` | `VARCHAR(255) NOT NULL` | Display name. |
| `avatar_url` | `TEXT` | Nullable. |
| `role` | `VARCHAR(20) NOT NULL CHECK (role IN ('patient','doctor','admin'))` | Carried in the JWT. |
| `status` | `VARCHAR(20) NOT NULL CHECK (status IN ('pending','active','suspended','rejected'))` | Carried in the JWT. |
| `email_verified_at` | `TIMESTAMPTZ` | Nullable; set by module 3 on verification. |
| `timezone` | `VARCHAR(64) NOT NULL` | IANA tz. |
| `locale` | `VARCHAR(16) NOT NULL` | e.g. `en`, `ar`. |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | |
| `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | Bumped by the service on every update. |
| `deleted_at` | `TIMESTAMPTZ` | Soft-delete; nullable, no default. |

Constraints & indexes:
- `CONSTRAINT uq_users_public_id UNIQUE (public_id)` — also serves public-id equality lookups
  (`/users/:id` in later modules); no separate index is created (a UNIQUE constraint is already a btree).
- `CREATE UNIQUE INDEX uq_users_email ON users (email) WHERE deleted_at IS NULL;` — one live account per
  email; drives the `findByEmail` login path and the register uniqueness pre-check. A soft-deleted row
  does not block re-registration.
- `CREATE INDEX idx_users_status ON users (status);` — admin status filtering (later module).

No `updated_at` trigger; the service sets `updated_at = NOW()` on write (explicit, per §4/§8).

### 2.2 `refresh_tokens` (owned by `sessions`; migration ships here — decision #4)

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL PRIMARY KEY` | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | External session id. |
| `user_id` | `BIGINT NOT NULL` | Owner. |
| `token_hash` | `VARCHAR(255) NOT NULL` | SHA-256 of the raw refresh token; raw token never stored. |
| `expires_at` | `TIMESTAMPTZ NOT NULL` | Absolute expiry (`REFRESH_TTL_DAYS`). |
| `revoked_at` | `TIMESTAMPTZ` | Nullable; set on rotation/logout/reuse/suspension. |
| `device_info` | `VARCHAR(255)` | Nullable; from the `User-Agent` header (decision #5). |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | |

Constraints & indexes:
- `CONSTRAINT fk_refresh_tokens_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`.
- `CONSTRAINT uq_refresh_tokens_public_id UNIQUE (public_id)`.
- `CREATE INDEX idx_refresh_tokens_user_id ON refresh_tokens (user_id);` — list/revoke a user's sessions; covers the FK.
- `CREATE INDEX idx_refresh_tokens_token_hash ON refresh_tokens (token_hash);` — validate a presented refresh token on logout / `/auth/refresh`.

### 2.3 `email_verifications` (owned by `email-verification`; migration ships here — decision #4)

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL PRIMARY KEY` | |
| `user_id` | `BIGINT NOT NULL` | Owner. |
| `token` | `VARCHAR(255) NOT NULL` | SHA-256 of the single-use secret (hashed at rest). |
| `expires_at` | `TIMESTAMPTZ NOT NULL` | Absolute expiry. |
| `verified_at` | `TIMESTAMPTZ` | Nullable; set by module 3 when consumed. |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | |

Constraints & indexes:
- `CONSTRAINT fk_email_verifications_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`.
- `CREATE INDEX idx_email_verifications_user_id ON email_verifications (user_id);` — find a user's outstanding verification; covers the FK.
- `CREATE INDEX idx_email_verifications_token ON email_verifications (token);` — look up a verification by token (module 3).

`password_resets` and `user_status_events` are **not** created in this slice (owned by later modules).

---

## 3. API contract

Envelope everywhere (§15): success `{ success:true, data, meta? }`, error
`{ success:false, error:{ code, message, correlationId } }`. The **register**, **logout**, and
**PATCH /me** state-changers run behind `idempotency({strict:true})` (§10 — 400 `IdempotencyKeyRequired`
if the header is missing); **login is exempt** (§3.2 — it mints a fresh session per call and must not
cache cookies/tokens). Where noted, a rate-limit middleware also applies. None of the `auth` endpoints
are list endpoints, so no cursor pagination applies here.

### 3.1 `POST /auth/register` — create an account
- **Auth:** none. **Middleware:** `idempotency({strict:true})` → `rateLimit(register)` (idempotency first
  so a cached retry short-circuits before it consumes rate-limit budget — review-20260728-0352).
- **Request DTO — `RegisterRequestDto`** (mirrors `RegisterRequest`):

  | Field | Rule |
  |---|---|
  | `email` | `@IsEmail()` |
  | `password` | `@IsString() @MinLength(8) @MaxLength(128)` |
  | `fullName` | `@IsString() @MinLength(2) @MaxLength(255)` |
  | `phone?` | `@IsOptional() @IsString() @MaxLength(32)` |
  | `role` | `@IsEnum(RegisterableRole)` — **`patient` \| `doctor` only** (decision #3). `admin` is rejected with `400 ValidationError` (admins are provisioned out-of-band). |
  | `timezone` | `@IsString() @MaxLength(64)` |
  | `locale` | `@IsString() @MaxLength(16)` |

- **Response:** `201` `UserResponse` (`{ success:true, data: User }`), no cookies set (the user must
  verify email, then log in).
- **Status / errors:** `201` created · `400 ValidationError` · `409 EmailInUse` · `429 RateLimited`.
- **Header:** `Idempotency-Key` required.

### 3.2 `POST /auth/login` — authenticate
- **Auth:** none. **Middleware:** `rateLimit(login)` only. **Login is NOT idempotent** (no
  `Idempotency-Key` required): each call mints a *fresh* session (a new refresh-token family), so a cached
  body-replay would omit the auth cookies (leaving the client unauthenticated) and caching the cookies
  would persist the raw refresh token in Redis at rest (§7/§14). A genuine client retry simply mints a new
  session; abuse is bounded by `rateLimit(login)`, not idempotency (review-20260728-0352 follow-up,
  recorded as [ADR 0008](../adr/0008-idempotency-excludes-secret-minting-auth-flows.md)).
- **Request DTO — `LoginRequestDto`** (mirrors `LoginRequest`): `email` `@IsEmail()`; `password`
  `@IsString() @MinLength(8) @MaxLength(128)`.
- **Response:** `200` `UserResponse`; sets two httpOnly cookies via `setAuthCookie`:
  - `access_token` (`ACCESS_COOKIE`), `maxAge = toMs(env.jwt.accessTtl)`.
  - `refresh_token` (`REFRESH_COOKIE`), `maxAge = toMs(`${env.jwt.refreshTtlDays}d`)`.
- **Status / errors:** `200` ok · `400 ValidationError` · `401 InvalidCredentials` (generic, never
  reveals whether the email exists, whether the password was wrong, **or** whether the account is
  suspended/rejected) · `429 RateLimited`. (No `400 IdempotencyKeyRequired` — login is exempt.)
- **Login status gate (decision #2):** after a successful credential check, the service refuses to
  issue a session to a `suspended` or `rejected` account, returning the **identical** generic
  `401 InvalidCredentials` (no enumeration). `pending` and `active` accounts log in normally (the JWT
  carries `status` so Care authorizes locally; `pending` still needs to verify email for gated actions).
- **Header:** `Idempotency-Key` NOT required (login is exempt from idempotency — see above).

### 3.3 `POST /auth/logout` — end the current session
- **Auth:** `authenticate` (cookieAuth). **Middleware:** `idempotency({strict:true})`.
- **Request:** no body. Reads the `refresh_token` cookie to identify the session to revoke.
- **Behaviour:** `SessionService.revokeCurrent(rawRefreshToken)` sets `revoked_at`, then both cookies
  are cleared with `clearAuthCookie`. Idempotent: a missing/already-revoked refresh cookie still clears
  cookies and returns `200` (logout never fails on an already-dead session).
- **Response:** `200` `SuccessMessage` (`{ success:true, data:{ message:"ok" } }`).
- **Status / errors:** `200` ok · `401 Unauthenticated` (no valid access cookie).
- **Header:** `Idempotency-Key` required.

### 3.4 `GET /auth/me` — read own profile
- **Auth:** `authenticate` (cookieAuth). Ownership is implicit — the service loads
  `req.user.userId`, never an id from the client.
- **Response:** `200` `UserResponse`.
- **Status / errors:** `200` ok · `401 Unauthenticated`. (`404 UserNotFound` only if the account was
  hard-removed under a live token — not expected; see errors table.)

### 3.5 `PATCH /auth/me` — partial self-update
- **Auth:** `authenticate` (cookieAuth). **Middleware:** `idempotency({strict:true})`.
- **Request DTO — `UpdateMeRequestDto`** (mirrors `UpdateMeRequest`, `minProperties: 1`):

  | Field | Rule |
  |---|---|
  | `fullName?` | `@IsOptional() @IsString() @MinLength(2) @MaxLength(255)` |
  | `phone?` | `@IsOptional() @ValidateIf(v => v !== null) @IsString() @MaxLength(32)` (nullable) |
  | `avatarUrl?` | `@IsOptional() @ValidateIf(v => v !== null) @IsUrl()` (nullable) |
  | `timezone?` | `@IsOptional() @IsString() @MaxLength(64)` |
  | `locale?` | `@IsOptional() @IsString() @MaxLength(16)` |

  `role`, `status`, `email`, `email_verified_at` are **not** accepted — `whitelist:true` +
  `forbidNonWhitelisted:true` in `validateBody` reject any such key with `400 ValidationError`. The
  `minProperties:1` rule is enforced by a `@IsNotEmptyObject()`-style guard on the DTO (empty body →
  `400 ValidationError`).
- **Response:** `200` `UserResponse` (the updated profile).
- **Status / errors:** `200` ok · `400 ValidationError` · `401 Unauthenticated`.
- **Header:** `Idempotency-Key` required.

### 3.6 JWT — access token claim set (decision #1)

Signed **RS256** with `env.jwt.accessPrivateKey`; TTL `env.jwt.accessTtl` (15m). Verified by
`lib/auth/authenticate.ts`, which reads `sub` (falling back to `userId`).

| Claim | Value |
|---|---|
| `sub` | `String(users.id)` — the **internal bigint id** (decision #1) |
| `user_id` | `users.id` — same internal id, explicit for downstream clarity |
| `role` | `users.role` |
| `status` | `users.status` |
| `iat` | issued-at (seconds; `pkg/utils/time.nowSec`) |
| `exp` | `iat + toMs(env.jwt.accessTtl)/1000` (set via `jsonwebtoken` `expiresIn`) |

Rationale: Care correlates on the internal id used by `/internal/users?ids=` and `/users/:id`, so the
token subject is the internal id, not `public_id`. This is baked into every downstream service — see
Open Q1 for the human sign-off.

---

## 4. Business rules (unit-test each — §12/§13)

1. **argon2id hashing.** Passwords are hashed with argon2id using `env.argon2` params; the plaintext
   and the hash are never logged, never returned in any DTO, and never placed in `USERS_COLUMNS`
   output that reaches a response. (Test: a register call logs nothing containing the password/hash;
   `UserResponseDto` has no `passwordHash`.)
2. **Register is atomic (all-or-nothing, §8).** `AuthService.register` opens `trx = await db.transaction()`,
   inserts the user via `userRepository.insert(data, trx)`, then calls
   `EmailVerificationService.issue(userId, trx)` inside the **same** trx, then commits. If token
   issuance throws, the whole trx rolls back and **no** user row persists. (Test: force `issue` to
   throw → `users` row count unchanged.)
3. **New accounts are `pending`.** Register always writes `status = 'pending'` and
   `email_verified_at = NULL`, regardless of request input. (Test: registered user has status pending.)
4. **Email uniqueness among live rows.** Register pre-checks `findByEmail` and also relies on
   `uq_users_email … WHERE deleted_at IS NULL`; a duplicate live email → `409 EmailInUse`. A
   unique-violation from a concurrent insert is caught and mapped to the same `409`. (Test: second
   register with same email → 409.)
5. **Login is timing-safe and non-enumerating.** On unknown email, the service still performs an
   argon2 verify against a dummy hash before returning `401 InvalidCredentials`; a wrong password
   returns the identical `401`. The error never distinguishes the two cases. (Test: unknown-email and
   wrong-password both return `401 InvalidCredentials` with the same body.)
6. **Access token carries `user_id, role, status`.** Login issues the JWT per §3.6. (Test: decoded
   token contains the internal id in `sub`/`user_id`, plus role and status.)
7. **First session is issued via the seam.** Login calls `SessionService.issue(userId, deviceInfo)`
   (its own trx or single-statement) which writes the first `refresh_tokens` row (hashed) and returns
   the raw token for the cookie. `device_info` is the `User-Agent` header, truncated to 255 chars,
   `null` if absent (decision #5). (Test: after login, one refresh_tokens row exists with a hash, not
   the raw token.)
8. **Logout revokes only the current session.** `revokeCurrent` sets `revoked_at` on the row whose
   `token_hash` matches the presented refresh cookie; other sessions are untouched. Missing/dead
   refresh cookie → still `200`, cookies cleared. (Test: logout revokes exactly the current row.)
9. **`/auth/me` reads only the caller.** The service loads by `req.user.userId`; no id is accepted from
   the client. (Test: two users; each `GET /auth/me` returns only their own record.)
10. **`/auth/me` cannot change role/status/email/verification.** Those keys are rejected at validation
    and are never in the update column set. (Test: PATCH with `role`/`status` → `400 ValidationError`;
    verified separately that the persisted row is unchanged.)
11. **`updated_at` is bumped on update.** `updateById` sets `updated_at = NOW()`. (Test: updated_at
    advances after PATCH.)
12. **Login blocks suspended/rejected (decision #2).** After a valid credential check, a `suspended` or
    `rejected` account is refused with the same generic `401 InvalidCredentials` (no new session, no
    enumeration); `pending`/`active` succeed. (Test: valid creds on a suspended account → `401`, and
    **no** `refresh_tokens` row is written.)
13. **Register rejects `admin` role (decision #3).** `RegisterableRole` admits only `patient`/`doctor`;
    a request with `role: "admin"` fails validation with `400 ValidationError` and no user is created.
    (Test: register with `admin` → 400, user count unchanged.)

### Transaction ownership (§8)
The **service** owns transactions (`db.transaction()`), commits/rolls back, and passes `conn` down.
Every repository function and every seam takes `conn: Knex = db` so it composes into the caller's trx;
repositories never open their own transaction and never `SELECT *`.

---

## 5. Module skeleton (files to create — §5/§17 order)

```
src/app/auth/
  entity/user.entity.ts            # plain class, constructor(Partial<UserEntity>), no DB/decorators
  dto/register-request.dto.ts      # RegisterRequestDto (class-validator)
  dto/login-request.dto.ts         # LoginRequestDto
  dto/update-me-request.dto.ts     # UpdateMeRequestDto
  dto/user-response.dto.ts         # UserResponseDto with static from(entity) — never includes passwordHash
  repository/user.repository.ts    # exported fns; USERS_COLUMNS + private toEntity(row); conn?: Knex = db
  service/auth.service.ts          # @injectable(); owns trx; throws AppError; register in container.ts
  controller/auth.controller.ts    # @injectable(); arrow methods; validate → service → DTO → sendSuccess
  routes.ts                        # wire authenticate / rateLimit / idempotency to controller methods
  enums.ts                         # Role, Status string enums (match DB CHECK); RegisterableRole = patient|doctor (decision #3)
  errors.ts                        # AppError instances (§6 table)
  types.ts                         # module type aliases (IssuedToken, IssuedSession, UpdateUserPatch, JwtClaims)
```

Minimal seams created in their owning modules' folders (issuance primitives only):
```
src/app/email-verification/
  service/email-verification.service.ts   # @injectable(); issue(userId, conn?) -> IssuedToken
  repository/email-verification.repository.ts
src/app/sessions/
  service/session.service.ts               # @injectable(); issue(...) , revokeCurrent(...)
  repository/refresh-token.repository.ts
  cookies.ts                               # export REFRESH_COOKIE = "refresh_token"
```

Wiring & infra:
```
src/migrations/<ts>_create_users.ts
src/migrations/<ts>_create_refresh_tokens.ts
src/migrations/<ts>_create_email_verifications.ts
src/lib/http/rate-limit.ts                 # NEW Redis-backed limiter (see Open Q4) — rateLimit(name, opts)
src/lib/di/tokens.ts                       # add AuthService, AuthController, SessionService, EmailVerificationService
src/lib/di/container.ts                    # register the above (@injectable services + controller)
src/routes.ts                              # mount authRoutes under "/auth"
```

Tests:
```
tests/unit/auth/auth.service.test.ts       # business rules 1–11
tests/integration/auth.test.ts             # register→login→me→patch→logout happy path + 400/401/409
```

**Repository surface (`user.repository.ts`):** `USERS_COLUMNS` const; private `toEntity(row)`;
`insert(data, conn?)`, `findByEmail(email, conn?)` (live rows only, includes `password_hash` for
login), `findById(id, conn?)`, `updateById(id, patch, conn?)` (sets `updated_at = NOW()`). No `SELECT *`.

---

## 6. Error codes

Stable `AppError` instances in `src/app/auth/errors.ts` (name = `code` in the envelope, §15). Auth
infra errors are reused from `src/lib/auth/errors.ts`.

| ErrorName (`code`) | HTTP | Source | When |
|---|---|---|---|
| `ValidationError` | 400 | `lib/validation/validate.ts` | Request DTO fails class-validator (incl. empty PATCH body, forbidden keys). |
| `IdempotencyKeyRequired` | 400 | `lib/idempotency` | `Idempotency-Key` header missing on a strict POST. |
| `InvalidCredentials` | 401 | `auth/errors.ts` | Login: unknown email **or** wrong password (identical response). |
| `Unauthenticated` | 401 | `lib/auth/errors.ts` | No/invalid access cookie on `/auth/me`, `/auth/logout`. |
| `InvalidToken` | 401 | `lib/auth/errors.ts` | Access cookie present but malformed/expired. |
| `EmailInUse` | 409 | `auth/errors.ts` | Register with an email already used by a live account. |
| `UserNotFound` | 404 | `auth/errors.ts` | Authenticated id resolves to no live row (defensive; not expected in normal flow). |
| `RateLimited` | 429 | `lib/http/rate-limit.ts` | Register/login rate limit exceeded. |

Declarations (wording is stable):
```ts
export const InvalidCredentialsError = new AppError("Invalid email or password", 401, "InvalidCredentials");
export const EmailInUseError = new AppError("Email already in use", 409, "EmailInUse");
export const UserNotFoundError = new AppError("User not found", 404, "UserNotFound");
```

---

## 7. Security

- **Hashing:** argon2id, params from `env.argon2` (`ARGON2_MEMORY_KIB`, `ARGON2_TIME_COST`,
  `ARGON2_PARALLELISM`); bcrypt (≥12 rounds) is a documented fallback only (ADR 0001). Plaintext and
  hash never logged. ([security.md](../architecture/security.md))
- **Access cookie:** `access_token`, httpOnly, `Secure` (prod), `SameSite=strict`, `maxAge` from
  `pkg/utils/time` — set via `setAuthCookie` (`lib/utils/cookie.ts`). RS256, private key from env.
- **Refresh cookie:** `refresh_token`, same cookie policy; only the SHA-256 hash is stored server-side.
  The raw refresh token exists only in transit (the cookie) and is **never** persisted anywhere at rest —
  in particular the idempotency cache stores only `{statusCode, body}`, never `Set-Cookie` (§7/§14), which
  is why cookie-minting login is exempt from idempotency (§3.2).
- **Non-enumeration:** login returns a single generic `401 InvalidCredentials`; register returns
  `409 EmailInUse` (registration is not an enumeration surface per contract). Timing is equalised by a
  dummy argon2 verify on unknown email.
- **RBAC/ownership (deny-by-default):** `/auth/me` (GET/PATCH) and `/auth/logout` require a valid user
  JWT; the subject is always resolved from `req.user`, never from client input. No role guard is needed
  on `/auth` (any authenticated user acts on their own record).
- **Rate-limited endpoints:** `POST /auth/register`, `POST /auth/login` (credential-stuffing / signup
  abuse — [security.md](../architecture/security.md)). Failed-login policy is progressive
  rate-limiting, **no hard account lockout** (ADR 0003).
- **Idempotency:** `register`, `logout`, and `PATCH /me` run behind `idempotency({strict:true})`; **login
  is exempt** (§3.2) — it mints a fresh session per call and its cookie response must never be cached
  (would store a raw token at rest). The idempotency middleware itself never persists `Set-Cookie`.
- Secrets are `zod`-validated env with no defaults; `helmet` + CORS are applied at the app level
  (bootstrap).

---

## 8. Out of scope (this module)

- `POST /auth/refresh` — rotation + reuse detection live in the **sessions** module (module 2). `auth`
  issues only the *first* refresh token.
- Session list / revoke-all (`/users/:id/sessions`) — sessions module.
- `verify-email` / `resend-verification` — **email-verification** module (module 3) builds on the same
  table; this slice only writes the initial token via the seam.
- `forgot-password` / `reset-password` / `change-password` — **password-management** module (module 4).
- All `/users/*` admin surfaces and all `/internal/*` service routes.
- Sending the verification email itself — notifications are async and never block registration (§18).
  The raw token returned by `issue` is handed to the (future) notification path, never logged.

Platform-altitude concerns (NFR/SLO targets, capacity/argon2 budget model, deployment topology) live in
the hub and this service's [capacity](../architecture/capacity.md) shard — referenced, not restated.

---

## 9. Open questions (RESOLVED)

All four resolved by the product owner on **2026-07-28**; spec is `approved`.

1. **JWT subject = internal id.** ✅ **Resolved: internal bigint `id`.** `sub`/`user_id` carry the
   internal id (Care correlates on internal ids used by `/internal/users?ids=` and `/users/:id`). See §3.6.
2. **Login for non-`active` accounts.** ✅ **Resolved: allow `pending`/`active`; block `suspended` and
   `rejected`** at login with a generic `401 InvalidCredentials` (no enumeration). Implemented as the
   login status gate in §3.2 and business rule 12. Preserves "suspension revokes all sessions".
3. **Self-registration role.** ✅ **Resolved: restrict public registration to `patient`/`doctor`; reject
   `admin`.** Enforced via `RegisterableRole` (§3.1, business rule 13). Admins are provisioned
   out-of-band. **This narrows the contract** → `openapi.yaml` `RegisterRequest.role` is updated to the
   `patient|doctor` enum by this slice (the contract remains source of truth and now matches).
4. **Rate-limit middleware home + values.** ✅ **Resolved: new Redis-backed `lib/http/rate-limit.ts`**
   (`rateLimit(name, {windowMs, max, keyBy})`). Values: **login 10 / 15 min per IP+email**, **register
   5 / hour per IP**; the same limiter is reused by the later reset/resend surfaces. Tunable via env later.

**Contract vs data-model note (contract wins, no code decision needed):** the `User` response schema in
`openapi.yaml` **requires** the internal `id` (int64), while
[data-model.md](../architecture/data-model.md) says the internal `id` is "never exposed."
`UserResponseDto.from()` follows the contract and includes both `id` and `publicId`. Flagged here so the
data-model prose can be reconciled (it derives from the contract).

---

## 10. As-built notes

_Implemented 2026-07-28 (`/develop`). `npm run typecheck` passes clean._

### Open-Question resolutions — all followed
- **OQ1 (JWT subject = internal id).** `lib/auth/access-token.ts` sets both `sub = String(users.id)` and
  `user_id = users.id` (RS256, `env.jwt.accessPrivateKey`). Matches §3.6.
- **OQ2 (login status gate).** `AuthService.login` blocks `suspended`/`rejected` AFTER a valid credential
  check with the identical generic `401 InvalidCredentials` and writes **no** session; `pending`/`active`
  proceed. Matches business rule 12.
- **OQ3 (registration role).** `RegisterableRole = patient|doctor`; `admin` is rejected by `@IsEnum` →
  `400 ValidationError`. The contract already carries the narrowed `RegisterRequest.role` enum, so no
  further contract change was needed this slice.
- **OQ4 (rate-limit home + values).** New `lib/http/rate-limit.ts` (`rateLimit(name, {windowMs, max, keyBy})`),
  Redis-backed, **fail-open** on Redis errors. Wired values: **login 10 / 15 min** keyed by `IP:email`
  (email lower-cased), **register 5 / 60 min** keyed by IP.

### Argon2 params source
argon2**id** via `argon2.hash(pw, {type: argon2.argon2id, memoryCost: env.argon2.memoryKib,
timeCost: env.argon2.timeCost, parallelism: env.argon2.parallelism})` — all three from
`lib/config/env.ts` (`ARGON2_MEMORY_KIB`/`ARGON2_TIME_COST`/`ARGON2_PARALLELISM`, no defaults). Login
equalises timing with a lazily-built, cached dummy hash using the same params.

### Review fixes — review-20260728-0352 (`/develop auth --fix-review`)
- **[Medium] Login idempotency + Set-Cookie (two-step, final resolution).** The original finding was that
  an idempotent login retry replayed the JSON body with **no cookies**. A first pass had idempotency cache
  and replay `Set-Cookie`; the verifying re-review flagged that as a NEW Medium security regression — the
  login `Set-Cookie` carries the **raw refresh token**, so caching it (Redis, 24h) persists a replayable
  token at rest (§7/§8/§14). **Final spec-owner decision (implemented):** (1) the idempotency middleware
  stores/replays **only** `{statusCode, body}` — **never** `Set-Cookie` (no auth token ever written to the
  idempotency store); (2) **`POST /auth/login` is exempt from idempotency** — it mints a fresh session
  each call, so replaying a cached body is wrong and caching cookies is unsafe; a genuine retry simply
  mints a new session and `rateLimit(login)` guards abuse. This decision is recorded as
  [ADR 0008](../adr/0008-idempotency-excludes-secret-minting-auth-flows.md) (service-local; it also
  pre-exempts `POST /auth/refresh` for the sessions module). `register` (no cookies; duplicate-account
  protection) and `logout` (stores no secret; clears cookies via expiry) stay idempotent. Files:
  `src/lib/idempotency/idempotency.ts`, `src/app/auth/routes.ts`. Unit test
  `tests/unit/lib/idempotency.test.ts` now asserts `Set-Cookie` is never persisted; integration adds
  login-without-key (200) + fresh-session-per-login cases.
- **[Low] Case-insensitive email.** Email is normalized to lower-case on register (store) and on
  `findByEmail` (lookup, service + repository), so `Sam@x.com` and `sam@x.com` are one account and either
  case can log in. The partial-unique `uq_users_email` stays correct because every write is normalized.
  DTOs remain read-only. Covered by two new `auth.service.test.ts` cases.
- **[Low] Atomic rate-limit counter.** `lib/http/rate-limit.ts` fuses INCR + first-hit PEXPIRE into one
  Lua `EVAL`, so a crash between the two can no longer orphan a no-TTL (never-resetting) key. New unit
  test: `tests/unit/lib/rate-limit.test.ts`.
- **[Low] Idempotency before rate-limit.** `auth/routes.ts` orders `register` middleware as
  `idempotency({strict}) → rateLimit(...)` so a cached retry short-circuits before consuming budget.
  (`login` is exempt from idempotency — see the Medium follow-up above — so it runs `rateLimit(login)` only.)

### Deviations / decisions worth review
- **`IssuedToken`/`IssuedSession` live in `app/auth/types.ts`** (per spec §5). The seam services in
  `email-verification`/`sessions` import these types from `auth` — a type-only import back into the auth
  module. No runtime cycle (value imports flow auth → seams only).
- **DI resolution is lazy in `auth/routes.ts`.** `container.resolve(TOKENS.AuthController)` runs on first
  request (services registered as singletons), not at module load, because `registerContainer()` runs in
  `main()` AFTER the route module is imported. Integration tests must call `registerContainer()` before
  issuing requests.
- **Email-verification token TTL** is a local constant (`24h`) in `EmailVerificationService` — there is no
  `EMAIL_VERIFICATION_TTL` env var yet (adding env requires a schema change, out of scope here). Module 3
  may promote it to `env`.
- **`users` indexes.** Only `uq_users_public_id UNIQUE (public_id)` is created for `public_id`; the
  redundant `idx_users_public_id` was **removed** (review-20260728-0352, Low). A UNIQUE constraint is
  already a btree, so it serves public-id equality lookups without a duplicate index. Migrations are
  pre-release/unapplied, so `20260728120001_create_users.ts` was edited in place (no new migration).
- **`USERS_COLUMNS` includes `password_hash`.** A single projection is used for all reads (login needs the
  hash); `UserResponseDto.from()` never copies it to the wire, so it never leaves the service boundary.
- **New shared primitive** `pkg/crypto/token.ts` (`generateToken`/`hashToken`, SHA-256) is used by both
  issuance seams; raw tokens are returned for the cookie/notification path and never logged or persisted.

### Seam signatures (for the test author)
- `EmailVerificationService.issue(userId: number, conn?: Knex): Promise<IssuedToken>`
- `SessionService.issue(userId: number, deviceInfo: string | null, conn?: Knex): Promise<IssuedSession>`
- `SessionService.revokeCurrent(rawRefreshToken: string, conn?: Knex): Promise<void>`
- `signAccessToken({userId, role, status}): string` — exported from `lib/auth/access-token.ts`; verify
  in tests with `env.jwt.accessPublicKey` (RS256). `REFRESH_COOKIE` from `app/sessions/cookies.ts`,
  `ACCESS_COOKIE` from `lib/auth/authenticate.ts`.
