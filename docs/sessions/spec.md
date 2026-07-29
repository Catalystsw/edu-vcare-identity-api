---
title: "Sessions — Spec"
owner: identity-team
service: identity-service
module: sessions
status: approved
diataxis: reference
last_verified: 2026-07-28
tags: [sessions, spec, module, user-story-1]
related: [brainstorm, sessions-tokens, security, data-model, api]
---

# Sessions — Spec

**User Story 1 — "Self-Service Identity Lifecycle", module 2 of 4.** Owns the **refresh-token
lifecycle**: rotation, reuse detection → family revocation, the session list/revoke surfaces, and the
`revokeAllForUser` primitive that password-management (module 4) and suspension (modules 5/6) depend on.
Builds directly on the `SessionService.issue` / `revokeCurrent` seams and the `refresh_tokens` table
that the `auth` slice shipped.

> **Source of truth.** This spec MIRRORS [`contracts/openapi.yaml`](../../contracts/openapi.yaml)
> (`POST /auth/refresh`, `GET /users/{id}/sessions`, `DELETE /users/{id}/sessions`, `Session` +
> `SessionListResponse`). Where prose and contract disagree, **the contract wins** — such conflicts are
> listed under [Open Questions](#9-open-questions--contract-notes) rather than silently resolved.
>
> **Doc altitude (hub [ADR 0004](../../../vcare-hub/adr/0004-doc-altitude-split.md)).** This is a
> SCOPED service doc. Platform-altitude context (NFR/SLO, capacity model, deployment topology) lives in
> the hub and is linked, never copied.
>
> **Status is `approved`** — every decision was pre-resolved in
> [brainstorm.md](./brainstorm.md); the one contract observation below is non-blocking (already resolved
> by a locked brainstorm decision). Ready for Implementation.

---

## 1. Overview

### What the module owns
The refresh-token / session surface, backed by the `refresh_tokens` table (owned by `sessions`; the
`create_refresh_tokens` migration physically shipped in the `auth` slice because login issues the first
row — decision #4 of the auth spec). This module now makes that table do real work:

| Endpoint | Job |
|---|---|
| `POST /auth/refresh` | Validate the presented refresh token → revoke it → issue a fresh access + refresh pair in the **same family**. Reuse of an already-revoked token → **revoke the whole family** → `401`. |
| `GET /users/:id/sessions` | List a user's **active** sessions (owner **or** admin); mark the calling session `current: true`. |
| `DELETE /users/:id/sessions` | Revoke **all** of a user's sessions (owner or admin) — "log out everywhere". |

Plus the cross-module **service primitive** `SessionService.revokeAllForUser(userId, conn?)` — consumed
by password reset/change (module 4) and account suspension (modules 5/6, Integration Case 3). It is a
seam like `issue`/`revokeCurrent`, **not** an endpoint.

### Key principles
- **Rotation is one transaction** (ADR 0002 / [sessions-tokens.md](../architecture/sessions-tokens.md)):
  revoke the presented row and insert the new row atomically; only the SHA-256 `token_hash` is stored,
  never the raw token.
- **Reuse detection → revoke the family.** Presenting an already-revoked refresh token signals theft or
  replay; Identity revokes every row sharing the token's `family_id` → `401 InvalidToken`.
- **A "family"** is the chain of refresh tokens descended from one login: `issue` (a new login) starts a
  fresh `family_id`; `rotate` carries the parent's `family_id` onto the child. Revoking the family
  closes every descendant at once.
- **Ownership, not just role** (§14): `/users/:id/sessions` is **owner-or-admin**, resolved
  **server-side** in the service (`caller.userId === :id` OR `caller.role === 'admin'`), never from
  client input. `restrictTo('admin')` alone is wrong here (it is role-only).
- **One error envelope** (§15). Refresh is non-enumerating: missing, blank, unknown, expired, and reused
  tokens all return the identical `401 InvalidToken`.

### Dependencies on other modules
| Seam (owner module) | Signature | Why sessions needs it |
|---|---|---|
| `UserReaderService.findActiveById` (owner: `auth`, which owns `users`) | `findActiveById(id: number, conn?: Knex): Promise<UserEntity \| null>` | `rotate` must read the user's **current** `role`/`status` to mint the new access token; the list/revoke endpoints must `404` when an admin targets a non-existent `:id`. §5 forbids reaching into another module's repository, so this read goes through a **service seam**, not `user.repository` directly. |

**Why a new `UserReaderService` (baked decision, not an Open Question).** `AuthService` already depends
on `SessionService` (for `issue`/`revokeCurrent`), so injecting `AuthService` **into** `SessionService`
would create a DI cycle. A narrow, read-only `UserReaderService` in `app/auth/service/` (it wraps the
existing `userRepository.findById`) breaks the cycle: `AuthService → SessionService → UserReaderService
→ userRepository`. This mirrors the auth slice's "minimal seam in its owning module" pattern and keeps
the `users` table owned by `auth`.

Reused scaffold (do not reinvent): `lib/auth/authenticate.ts` (`authenticate`, `ACCESS_COOKIE`,
`req.user`), `lib/auth/errors.ts` (`InvalidTokenError`, `UnauthenticatedError`, `ForbiddenError`),
`lib/auth/access-token.ts` (`signAccessToken`), `lib/utils/cookie.ts`
(`setAuthCookie`/`clearAuthCookie`), `lib/idempotency/idempotency.ts` (stores only `{statusCode, body}`;
**never persists `Set-Cookie`/secrets** — auth as-built, [ADR 0008](../adr/0008-idempotency-excludes-secret-minting-auth-flows.md)),
`lib/http/response.ts` (`sendSuccess`), `pkg/crypto/token.ts` (`generateToken`/`hashToken`),
`pkg/utils/time.ts` (`addTime`, `isPast`), `app/sessions/cookies.ts` (`REFRESH_COOKIE`), `lib/config/env.ts`
(`env.jwt`), `lib/di/*`.

---

## 2. Database schema

One migration is **edited in place** (raw SQL per the **`write-migration`** skill; `TIMESTAMPTZ` UTC;
named FKs + covering indexes; each index commented with the query path). No new migration file is added.

### 2.1 `refresh_tokens` migration change — add `family_id`

ADR 0002's "family" needs a real column; the table `auth` shipped has none. Because
`20260728120002_create_refresh_tokens.ts` was introduced in this same **unreleased, never-applied**
migration batch, it is edited **in place** — consistent with the precedent where the `auth` fix dropped
a redundant `idx_users_public_id` in place rather than appending an `ALTER` (auth as-built). Adding the
`NOT NULL` column via an append-only `ALTER` on an already-populated table would require a backfill;
editing the unapplied `CREATE` is correct and cheaper.

**Column added** (a **critical column** — app-generated UUID v4, so `NOT NULL` with **no default**, per
§7; a fresh login sets it, rotation inherits the parent's):

```sql
family_id UUID NOT NULL,   -- refresh-token family (one login = one family); reuse detection revokes the whole family. ADR 0002.
```

Placed after `token_hash` in the `CREATE TABLE refresh_tokens (...)` body.

**Index added** (after the existing `idx_refresh_tokens_token_hash`):

```sql
-- Revoke an entire token family on refresh-token reuse detection (ADR 0002): UPDATE ... WHERE family_id = ?.
CREATE INDEX idx_refresh_tokens_family_id ON refresh_tokens (family_id);
```

The migration's header comment is updated to mention `family_id` (family = chain of tokens from one
login; reuse revokes the family).

### 2.2 Full `refresh_tokens` shape after the edit

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL PRIMARY KEY` | Internal PK; the `revokeById` target. |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | External **session id** (the `Session.id` in `/users/:id/sessions`). |
| `user_id` | `BIGINT NOT NULL` | Owner. |
| `token_hash` | `VARCHAR(255) NOT NULL` | SHA-256 of the raw refresh token; the raw token lives only in the cookie. |
| `family_id` | `UUID NOT NULL` | **NEW.** Refresh-token family (one login = one family). App-generated (UUID v4), no default. |
| `expires_at` | `TIMESTAMPTZ NOT NULL` | Absolute expiry (`REFRESH_TTL_DAYS`). |
| `revoked_at` | `TIMESTAMPTZ` | Nullable; set on rotation, logout, reuse-detection, or suspension. |
| `device_info` | `VARCHAR(255)` | Nullable; truncated `User-Agent` for the sessions list. |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | Session start; the list sort key. |

**Constraints & indexes**
- `CONSTRAINT fk_refresh_tokens_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`.
- `CONSTRAINT uq_refresh_tokens_public_id UNIQUE (public_id)`.
- `idx_refresh_tokens_user_id (user_id)` — list/revoke a user's sessions (`listActiveForUser`,
  `revokeAllForUser`); also covers the FK.
- `idx_refresh_tokens_token_hash (token_hash)` — validate a presented refresh token (`findByHash`) on
  `/auth/refresh` and logout.
- `idx_refresh_tokens_family_id (family_id)` — **NEW.** revoke a family on reuse detection
  (`revokeFamily`).

[data-model.md](../architecture/data-model.md) is reconciled in the same change (adds the `family_id`
row + `idx_refresh_tokens_family_id`).

---

## 3. API contract

Envelope everywhere (§15): success `{ success:true, data, meta? }`, error
`{ success:false, error:{ code, message, correlationId } }`. `DELETE /users/:id/sessions` runs behind
`idempotency({strict:true})` (§10 — `400 IdempotencyKeyRequired` if the header is missing).
**`POST /auth/refresh` is EXEMPT from idempotency** — like `/auth/login`, it mints a fresh (rotated)
refresh token every call, so replaying its cookie response would persist the raw token at rest (§7/§8/§14);
see [ADR 0008](../adr/0008-idempotency-excludes-secret-minting-auth-flows.md). `:id` is the **internal**
user id (matches the JWT `user_id`/`sub`, the auth decision #1), typed `integer int64` in the contract.

### 3.1 `POST /auth/refresh` — rotate the refresh token
- **Auth:** **no `authenticate` guard.** Refresh must succeed when the access token has already expired
  (that is its whole purpose); it authenticates off the **`refresh_token` cookie** (`REFRESH_COOKIE`),
  not the access cookie. See the [contract note](#9-open-questions--contract-notes).
- **Middleware:** **none** (no `idempotency`, no `authenticate`, not rate-limited). Refresh is exempt
  from idempotency per [ADR 0008](../adr/0008-idempotency-excludes-secret-minting-auth-flows.md): it
  rotates the refresh token on every call, so caching its `Set-Cookie` response would persist the raw
  token at rest (§7/§8/§14). **Accepted trade-off (ADR 0008):** if a client's refresh response is lost in
  transit, the retry presents the now-revoked token, trips reuse detection, and the family is revoked →
  the user re-logs-in. The window is tiny and the failure mode is safe (re-auth), not insecure. A
  rotation-grace cushion is deferred to [future.md](../architecture/future.md).
- **Request:** no body. Reads the raw refresh token from the `refresh_token` cookie.
- **Behaviour:** `SessionService.rotate(rawRefreshToken, deviceInfo)` (algorithm in §4.1). On success
  the controller sets both httpOnly cookies via `setAuthCookie`:
  - `access_token` (`ACCESS_COOKIE`), `maxAge = toMs(env.jwt.accessTtl)`.
  - `refresh_token` (`REFRESH_COOKIE`), `maxAge = toMs(`${env.jwt.refreshTtlDays}d`)`.
- **Response:** `200` `SuccessMessage` (`{ success:true, data:{ message:"ok" } }`) + the two rotated
  cookies.
- **Status / errors:** `200` ok · `401 InvalidToken` (missing / blank / unknown / expired / **reused**
  refresh token — identical response for all; a reuse additionally revokes the whole family as a side
  effect). No `400 IdempotencyKeyRequired` (refresh takes no idempotency key).
- **Header:** none required (no `Idempotency-Key`).
- **Not rate-limited:** refresh is absent from the §14 rate-limit list; reuse detection is its abuse
  control. Mirrors the contract (no `429` documented for `/auth/refresh`).

### 3.2 `GET /users/:id/sessions` — list a user's active sessions
- **Auth:** `authenticate` (cookieAuth). **Ownership-or-admin is resolved in the service**
  (`caller.userId === :id` OR `caller.role === 'admin'`), never from client input.
- **Middleware:** `authenticate` only (a read; no idempotency).
- **Request:** path param `id` (internal id). The service also reads the caller's own `refresh_token`
  cookie to compute the `current` flag (§4.2).
- **Active set:** `revoked_at IS NULL AND expires_at > NOW()`, ordered `created_at DESC`.
- **Response:** `200` `SessionListResponse` — `{ success:true, data: Session[] }`. Each `Session`:

  | Field | Source |
  |---|---|
  | `id` | `refresh_tokens.public_id` (UUID) — the **session** id, not the row PK. |
  | `deviceInfo` | `device_info` (nullable). |
  | `createdAt` | `created_at`. |
  | `expiresAt` | `expires_at`. |
  | `current` | `true` iff this row's `token_hash` equals `hashToken(caller's refresh cookie)`; else `false`. |

- **Not paginated (contract-driven exception to §9).** `SessionListResponse` has **no** `meta` /
  pagination block in the contract — it returns the **full active set**. The active-session count per
  user is tiny and bounded (a handful of devices), so cursor pagination is unnecessary. This is an
  intentional, contract-mandated exception to the "all lists are cursor-paginated" rule; flagged in the
  [contract notes](#9-open-questions--contract-notes). The response uses `sendSuccess` (an array), **not**
  `sendPaginated`.
- **Status / errors:** `200` ok · `401 Unauthenticated` (no/invalid access cookie) · `403 Forbidden`
  (authenticated but neither owner nor admin) · `404 NotFound` (admin targets a non-existent `:id`).

### 3.3 `DELETE /users/:id/sessions` — revoke all of a user's sessions
- **Auth:** `authenticate` (cookieAuth). Ownership-or-admin resolved in the service (as §3.2).
- **Middleware:** `authenticate` → `idempotency({strict:true})`.
- **Behaviour:** after the ownership/existence check, `SessionService.revokeAllForUser(:id)` sets
  `revoked_at = NOW()` on **every** still-live row for that user. Idempotent: a second call revokes 0
  rows and still returns `200`. This does **not** touch the caller's cookies (the DELETE is an
  administrative "log out everywhere"; the caller may be an admin acting on someone else). A user
  revoking their own sessions will find their next `/auth/refresh` returns `401` and must log in again;
  their short-lived access token expires on its own.
- **Response:** `200` `SuccessMessage` (`{ success:true, data:{ message:"ok" } }`).
- **Status / errors:** `200` ok · `400 IdempotencyKeyRequired` · `401 Unauthenticated` · `403 Forbidden`
  · `404 NotFound`.
- **Header:** `Idempotency-Key` required.

---

## 4. Business rules (unit-test each — §12/§13)

### 4.1 `rotate` algorithm (reuse detection, spelled out)

`SessionService.rotate(rawRefreshToken, deviceInfo, conn = db)`:

1. **Presence.** If `rawRefreshToken` is falsy/blank → throw `InvalidTokenError` (`401`). No enumeration.
2. **Hash lookup.** `row = refreshTokenRepository.findByHash(hashToken(rawRefreshToken), conn)` (uses
   `idx_refresh_tokens_token_hash`). If `row` is `null` → throw `InvalidTokenError`.
3. **Reuse check.** If `row.revokedAt !== null` (the presented token was **already revoked** — a normal
   client always holds the newest token, so this is theft/replay, or a token killed by suspension) →
   `await refreshTokenRepository.revokeFamily(row.familyId, conn)` (revokes every live sibling via
   `idx_refresh_tokens_family_id`) → throw `InvalidTokenError`. The family revoke runs on the
   auto-committing `conn` **before** the throw so it persists.
4. **Expiry.** If `isPast(row.expiresAt)` → throw `InvalidTokenError` (an expired-but-not-revoked token
   is not rotated; it is not reuse, so the family is left intact).
5. **User load.** `user = userReader.findActiveById(row.userId, conn)`. If `null` (account hard-removed /
   soft-deleted) → throw `InvalidTokenError`.
6. **Rotate in ONE transaction** (`trx = await conn.transaction()` when `conn` is the pooled `db`; the
   service owns the trx, repos take `trx`):
   - `revokeById(row.id, trx)` — sets `revoked_at = NOW()` on the presented row.
   - `newRaw = generateToken()`, `newExpires = addTime(new Date(), `${env.jwt.refreshTtlDays}d`)`.
   - `insert({ user_id: row.userId, token_hash: hashToken(newRaw), family_id: row.familyId,
     expires_at: newExpires, device_info: deviceInfo }, trx)` — the child stays in the **same family**.
   - commit (rollback + rethrow on error).
7. **Mint access token.** `accessToken = signAccessToken({ userId: user.id, role: user.role,
   status: user.status })` — a fresh JWT with the **same claim set** as login (internal id in
   `sub`/`user_id`, plus the user's **current** `role`/`status`, so a `pending→active` transition is
   reflected on refresh).
8. **Return** `{ accessToken, refresh: { rawToken: newRaw, expiresAt: newExpires }, user }` for the
   controller to set cookies.

### 4.2 `current`-flag resolution
`listActiveForUser(userId, currentRawToken?, conn?)` fetches the active rows, computes
`currentHash = currentRawToken ? hashToken(currentRawToken) : null`, and marks each entity
`isCurrent = row.tokenHash === currentHash`. When an **admin** lists another user's sessions, the
admin's own refresh cookie matches none of the target's tokens → every `current` is `false`. Correct.

### 4.3 Rules to unit-test
1. **Rotation revokes the presented token and issues a new one in the same family.** After `rotate`, the
   old row has `revoked_at` set and exactly one new live row exists with the **same** `family_id` and a
   **different** `token_hash`. (Test on real repo/fakes.)
2. **Reuse of a revoked token revokes the entire family.** Presenting a token whose row is already
   revoked → `revokeFamily(family_id)` is called and **every** row in that family ends `revoked_at`
   non-null → `401 InvalidToken`.
3. **Expired refresh → 401, family untouched.** A non-revoked but past-`expires_at` token → `401`; no
   `revokeFamily`, no new row.
4. **Missing/blank/unknown refresh → 401.** Each returns the identical `InvalidToken` (no enumeration),
   no DB writes.
5. **Fresh access JWT carries the same claims.** The token minted on refresh decodes to the internal id
   in `sub`/`user_id` plus the user's **current** `role`/`status` (verify with the RS256 public key).
6. **`issue` sets a fresh family.** `issue(userId, deviceInfo)` writes a row with a newly-generated
   `family_id` (a UUID v4) distinct from any prior login's family. (Regression guard for the changed seam.)
7. **Ownership: owner sees own sessions; admin sees any; other user → 403.** `GET /users/:id/sessions`
   with `caller.userId === :id` → `200`; `caller.role === 'admin'` on any `:id` → `200`; a
   non-owner non-admin → `403 Forbidden`. Ownership is resolved from `req.user`, never from the body/query.
8. **`404` on unknown target.** An admin requesting sessions for a `:id` with no live user → `404 NotFound`
   (existence checked via `UserReaderService`, not by an empty session list).
9. **`revokeAllForUser` kills every active row.** After it, no row for that user has `revoked_at IS NULL`;
   returns the count revoked and is idempotent (second call revokes 0, still `200`).
10. **`current` flag correctness.** In a list, exactly the row whose `token_hash` matches the caller's
    presented refresh cookie has `current: true`; all others `false`; an admin viewing another user sees
    all `false`.
11. **`revokeCurrent` unchanged.** Still revokes only the presented row and is safe on a missing/dead
    token (§4 rule 8 of the auth spec).

### 4.4 Transaction & seam ownership (§8)
The **service** owns transactions (`conn.transaction()`), commits/rolls back, and passes `trx` into
repositories; repositories never open their own transaction and never `SELECT *`. `revokeAllForUser`,
`revokeFamily`, `findByHash`, `listActiveForUser`, `revokeById`, and `insert` each take `conn: Knex = db`
so they compose into a caller's trx (e.g. module 4/6 revoking sessions inside the password-change /
suspension transaction).

### 4.5 Changed seam — re-run auth's tests
`SessionService.issue` now generates and stores `family_id`. Its **signature is unchanged**
(`issue(userId, deviceInfo, conn?)`), so `AuthService.login` still calls it identically. After this
change, **auth's unit tests must stay green** and auth's integration login→refresh flow must still write
a valid `refresh_tokens` row (now with a non-null `family_id`). `npm run typecheck` and the auth suites
are part of this module's Definition of Done (§17 — never mark done while they fail).

---

## 5. Module skeleton (files to create / modify — §5/§17 order)

**Migration (edit in place):**
```
src/migrations/20260728120002_create_refresh_tokens.ts   # + family_id column + idx_refresh_tokens_family_id + header comment
```

**Create:**
```
src/app/sessions/
  entity/session.entity.ts          # plain class, constructor(Partial<SessionEntity>); + isCurrent (resolved by service, default false)
  dto/session-response.dto.ts       # SessionResponseDto.from(entity) -> Session (id=publicId, deviceInfo, createdAt, expiresAt, current)
  controller/sessions.controller.ts # @injectable(); refresh / listSessions / revokeSessions; validate ctx → service → DTO → sendSuccess
  routes.ts                         # POST /auth/refresh, GET|DELETE /users/:id/sessions; wire authenticate + idempotency
  errors.ts                         # AppError instances local to this module (NotFound); reuse lib/auth/errors for the rest
src/app/auth/service/user-reader.service.ts   # @injectable() UserReaderService.findActiveById(id, conn?) — read-only seam over userRepository
tests/unit/sessions/session.service.test.ts   # business rules 1–11
tests/integration/sessions.test.ts            # login→refresh(rotate)→refresh-old-token(reuse→family revoked 401); list (current flag, owner/admin/403/404); revoke-all
```

**Modify:**
```
src/app/sessions/service/session.service.ts   # issue sets family_id; + rotate, listActiveForUser, revokeAllForUser, listSessions, revokeSessions, private assertOwnerOrAdmin; inject UserReaderService
src/app/sessions/repository/refresh-token.repository.ts  # + REFRESH_TOKEN_COLUMNS + toEntity + findByHash, revokeById, revokeFamily, revokeAllForUser, listActiveForUser; insert now writes family_id; keep revokeByTokenHash
src/app/sessions/types.ts             # + family_id on NewRefreshTokenRow; + RefreshTokenRow, RotateResult
src/lib/di/tokens.ts                  # + SessionsController, UserReaderService
src/lib/di/container.ts               # register UserReaderService, SessionsController
src/routes.ts                         # mount sessionRoutes
docs/architecture/data-model.md       # + family_id row + idx_refresh_tokens_family_id
docs/INDEX.md                         # add the sessions module row
```

### 5.1 Repository surface (`refresh-token.repository.ts`)
Exported functions, each `conn: Knex = db`; a `REFRESH_TOKEN_COLUMNS` const + private `toEntity(row)`;
never `SELECT *`.

| Function | SQL shape | Index used |
|---|---|---|
| `insert(data: NewRefreshTokenRow, conn?)` | `INSERT` incl. `family_id` | — |
| `findByHash(tokenHash, conn?): Promise<SessionEntity \| null>` | `SELECT <cols> WHERE token_hash = ? LIMIT 1` | `idx_refresh_tokens_token_hash` |
| `revokeById(id, conn?): Promise<number>` | `UPDATE ... SET revoked_at = NOW() WHERE id = ? AND revoked_at IS NULL` | PK |
| `revokeFamily(familyId, conn?): Promise<number>` | `UPDATE ... SET revoked_at = NOW() WHERE family_id = ? AND revoked_at IS NULL` | `idx_refresh_tokens_family_id` |
| `revokeAllForUser(userId, conn?): Promise<number>` | `UPDATE ... SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL` | `idx_refresh_tokens_user_id` |
| `listActiveForUser(userId, conn?): Promise<SessionEntity[]>` | `SELECT <cols> WHERE user_id = ? AND revoked_at IS NULL AND expires_at > NOW() ORDER BY created_at DESC` | `idx_refresh_tokens_user_id` |
| `revokeByTokenHash(tokenHash, conn?): Promise<number>` | **kept** (logout / `revokeCurrent`) | `idx_refresh_tokens_token_hash` |

`REFRESH_TOKEN_COLUMNS = ["id","public_id","user_id","token_hash","family_id","expires_at","revoked_at","device_info","created_at"]`.
`toEntity(row)` maps to `SessionEntity` (never exposes `token_hash` to the wire — it is used only for the
`current` comparison inside the service).

### 5.2 Service surface (`session.service.ts`)
| Method | Kind | Notes |
|---|---|---|
| `issue(userId, deviceInfo, conn?)` | seam (changed) | now generates `family_id` (UUID v4, app-side) and stores it. |
| `revokeCurrent(rawRefreshToken, conn?)` | seam (kept) | unchanged. |
| `rotate(rawRefreshToken, deviceInfo, conn?): Promise<RotateResult>` | endpoint | §4.1; returns `{ accessToken, refresh, user }`. |
| `revokeAllForUser(userId, conn?): Promise<number>` | seam + endpoint helper | **un-authorized** primitive consumed by modules 4/5/6; also called by the DELETE endpoint after authz. |
| `listActiveForUser(userId, currentRawToken?, conn?): Promise<SessionEntity[]>` | primitive | list + `current` resolution (§4.2), no authz. |
| `listSessions(caller: AuthUser, targetId, currentRawToken, conn?)` | endpoint | `assertOwnerOrAdmin` then `listActiveForUser`. |
| `revokeSessions(caller: AuthUser, targetId, conn?)` | endpoint | `assertOwnerOrAdmin` then `revokeAllForUser`. |
| `private assertOwnerOrAdmin(caller, targetId, conn?)` | guard | `403 Forbidden` if not owner/admin; then `UserReaderService.findActiveById` → `404 NotFound` if absent. Owner path (`caller.userId === targetId`) skips the existence read (a valid JWT implies the caller exists). |

### 5.3 Routes (`app/sessions/routes.ts`)
One `sessionRoutes` Router (mounted at `/` in `src/routes.ts`, alongside `authRoutes`), declaring the
full sub-paths so all three session routes live in one file:
```
sessionRoutes.post("/auth/refresh", idempotency({strict:true}), refresh)
sessionRoutes.get("/users/:id/sessions", authenticate, listSessions)
sessionRoutes.delete("/users/:id/sessions", authenticate, idempotency({strict:true}), revokeSessions)
```
Controller resolved lazily from DI (`container.resolve(TOKENS.SessionsController)`), matching the auth
router pattern.

---

## 6. Error codes

Stable `AppError` instances (name = `code` in the envelope, §15). Auth-infra errors are reused from
`src/lib/auth/errors.ts`; only `NotFound` is module-local (`src/app/sessions/errors.ts`).

| ErrorName (`code`) | HTTP | Source | When |
|---|---|---|---|
| `IdempotencyKeyRequired` | 400 | `lib/idempotency` | `Idempotency-Key` header missing on `POST /auth/refresh` or `DELETE /users/:id/sessions`. |
| `InvalidToken` | 401 | `lib/auth/errors.ts` | `/auth/refresh`: missing / blank / unknown / expired / **reused** refresh token (identical response; reuse also revokes the family). |
| `Unauthenticated` | 401 | `lib/auth/errors.ts` | No/invalid **access** cookie on `/users/:id/sessions`. |
| `Forbidden` | 403 | `lib/auth/errors.ts` | Authenticated but neither owner nor admin on `/users/:id/sessions`. |
| `NotFound` | 404 | `app/sessions/errors.ts` | Admin targets a `:id` with no live user. |

Declaration (wording stable):
```ts
export const NotFoundError = new AppError("User not found", 404, "NotFound");
```
Reused: `InvalidTokenError` (`"Invalid or expired token"`, 401, `InvalidToken`), `UnauthenticatedError`
(401, `Unauthenticated`), `ForbiddenError` (403, `Forbidden`) — all from `lib/auth/errors.ts`.

---

## 7. Security

- **Refresh tokens are opaque + hashed at rest** — only the SHA-256 `token_hash` is stored; the raw
  token lives solely in the httpOnly `refresh_token` cookie and is never logged or persisted.
- **Rotation + reuse detection** (ADR 0002): every refresh revokes the presented token; a replayed
  (already-revoked) token trips family revocation, making a stolen token self-limiting.
- **Cookies:** both `access_token` and `refresh_token` are re-issued on rotation via `setAuthCookie`
  (httpOnly, `Secure` in prod, `SameSite=strict`, `maxAge` from `pkg/utils/time` — never inline ms math).
- **RBAC + ownership, deny-by-default** (§14): `/users/:id/sessions` requires a valid user JWT
  (`authenticate`) **and** owner-or-admin, resolved **server-side** from `req.user` — never from client
  input. `restrictTo('admin')` is deliberately **not** used (it is role-only and would wrongly block an
  owner). `/auth/refresh` carries no role/ownership (it validates the refresh cookie).
- **`family_id` is a UUID v4** generated server-side; it is an opaque grouping key, never client-supplied.
- **No enumeration:** all refresh failure modes return the identical `401 InvalidToken`.
- **Idempotency** guards the state-changing POST/DELETE and replays `Set-Cookie` on retry, so a network
  retry of `/auth/refresh` cannot accidentally revoke a healthy family.
- Not rate-limited (refresh is outside the §14 list); `helmet` + CORS are applied app-wide at bootstrap.
- **Internal reads stay in `auth`:** the `users` table is read only via `UserReaderService`, never by a
  raw query from `sessions` (§5).

---

## 8. Out of scope (this module)

- **Login / register / logout** (`auth`, module 1 — done). `auth` issues only the *first* refresh token
  via `issue`; this module adds rotation/reuse/list/revoke.
- **`verify-email` / `resend-verification`** — `email-verification` module (module 3).
- **`forgot-password` / `reset-password` / `change-password`** — `password-management` module (module 4).
  Those flows **consume** `SessionService.revokeAllForUser` (this module exposes it) but own their own
  endpoints and tables.
- **The admin/internal status change that *triggers* suspension** — modules 5/6 and the
  `/internal/users/:id/status` surface (Integration Case 3). They call `revokeAllForUser`; the transition
  logic and `user_status_events` audit are theirs, not this module's.
- **All `/internal/*` service routes** and the service-token exchange.
- **Expired-row cleanup / reaper** — a periodic job to purge long-dead `refresh_tokens` rows is an
  operations concern (ADR 0002 consequences), not part of this request-path module.

Platform-altitude concerns (NFR/SLO, capacity/argon2 budget, deployment topology) live in the hub and
this service's [capacity](../architecture/capacity.md) shard — referenced, not restated.

---

## 9. Open questions / contract notes

No **blocking** open questions — every decision was pre-resolved in [brainstorm.md](./brainstorm.md).
Two non-blocking contract observations are recorded for traceability (the contract remains source of
truth; neither needs a human decision):

1. **`/auth/refresh` security scheme.** The contract marks `POST /auth/refresh` with `cookieAuth: []`
   (the scheme is the **`access_token`** cookie). Functionally, refresh **must not** require a valid
   access token — an expired-access client must still be able to refresh — so it validates the
   **`refresh_token`** cookie instead and applies no `authenticate` guard. This matches the locked
   brainstorm decision ("refresh has no auth guard, it uses the cookie"). The `cookieAuth` marker is read
   as "cookie-based" generally; no code change and no human decision required.
2. **`SessionListResponse` is unpaginated (exception to §9).** The contract's `SessionListResponse` has
   **no** `meta`/pagination block, so `GET /users/:id/sessions` returns the full active set via
   `sendSuccess` (array), not `sendPaginated`. This is an intentional, contract-mandated exception to the
   "all lists are cursor-paginated" rule — justified because active sessions per user are few and bounded.

---

## 10. As-built notes

Built by `/develop` on 2026-07-28. Implementation matches the spec; the deltas below are recorded for
traceability.

**Migration diff (`20260728120002_create_refresh_tokens.ts`, edited in place).** Added
`family_id UUID NOT NULL` immediately after `token_hash` in the `CREATE TABLE` body (critical column, no
default — a fresh login sets a new UUID v4, rotation inherits the parent's). Added
`CREATE INDEX idx_refresh_tokens_family_id ON refresh_tokens (family_id);` after
`idx_refresh_tokens_token_hash`, commented with its query path (reuse-detection family revoke). Header
comment extended to describe the family. `docs/architecture/data-model.md` already carried the
`family_id` row + `idx_refresh_tokens_family_id` (reconciled).

**`UserReaderService` wiring & DI-cycle note.** New `@injectable()` `UserReaderService` in
`src/app/auth/service/user-reader.service.ts` wraps `userRepository.findById`
(`findActiveById(id, conn?) -> UserEntity | null`). It exists solely to break a cycle: `AuthService`
already injects `SessionService`, so `sessions` cannot inject `AuthService` back. Final chain:
`AuthService → SessionService → UserReaderService → userRepository`. Registered as a singleton under a
new `TOKENS.UserReaderService`; `SessionService` injects it via constructor. `SessionsController` under
`TOKENS.SessionsController`. `SessionService`/`SessionsController` moved to a dedicated "sessions module"
block in `container.ts`.

**`rotate` transaction boundary (single-use under concurrency — review-20260728-0437).** The ENTIRE
read→check→rotate sequence runs in ONE `conn.transaction()`, and the presented row is read
`FOR UPDATE` (`findByHash(hash, trx, {forUpdate:true})`). This serializes two concurrent
`POST /auth/refresh` presenting the SAME still-live token on the row: the loser re-reads it
already-revoked and takes the reuse path instead of both minting a child (which would put two live
tokens in one family and bypass reuse detection). Reuse detection (`revokeFamily`) now runs inside the
trx and is committed before the `InvalidTokenError` throw. Defense-in-depth behind the lock: the revoke
of the presented row captures its affected-row count — a **0-row** revoke (the row was revoked between
the locked read and the revoke) is treated as reuse (`revokeFamily` + `InvalidTokenError`, **no** child
inserted). Only the happy path inserts the child and commits; any error path rolls back (a boolean
`committed` guard prevents a double-commit/double-rollback). Access-token minting happens after commit.
`findByHash` gained a `{forUpdate?}` option (`RefreshTokenLookupOptions` in `types.ts`).

**Refresh middleware — deviation from the stale §5.3 snippet.** The §5.3 code block still shows
`sessionRoutes.post("/auth/refresh", idempotency({strict:true}), refresh)`, but §3.1, the §9 contract
note, and [ADR 0008](../adr/0008-idempotency-excludes-secret-minting-auth-flows.md) all require refresh to
be EXEMPT from idempotency (it mints a fresh rotated token every call; caching its `Set-Cookie` would
persist a raw token at rest). As-built, `POST /auth/refresh` carries **no** middleware — no `authenticate`,
no `idempotency`, no rate-limit. The §5.3 snippet is superseded by the ADR-0008 correction.

**`sessionRoutes` mount.** Mounted at `/` in `src/routes.ts` (declares full sub-paths `/auth/refresh` and
`/users/:id/sessions`), alongside `authRoutes` at `/auth`.

**Regression — auth stayed green.** After the `issue` seam change (now generates + stores `family_id`;
signature unchanged), `npm test` = **7 suites / 69 tests passed** (includes auth's unit + controller
suites). `npm run typecheck` is **clean**. Sessions' own unit + integration suites are the next phase
(`/write-tests`) and are not yet written.
