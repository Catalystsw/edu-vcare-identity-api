---
title: "Users — Spec"
owner: identity-team
service: identity-service
module: users
status: approved
diataxis: reference
last_verified: 2026-07-28
tags: [users, spec, module, user-story-2, admin, status, audit]
related: [brainstorm, data-model, security, integration, rbac-ownership-guard]
---

# Users — Spec

**User Story 2, module 5 of 6.** The admin / account-administration surface. Owns the
`user_status_events` audit table and the **shared status-transition service** (`UserStatusService`) that
module 6 (`internal`) reuses. Reuses the `users` table (auth), `SessionService.revokeAllForUser`
(sessions), cursor pagination, and `UserResponseDto` (auth).

> **Source of truth.** This spec MIRRORS [`contracts/openapi.yaml`](../../contracts/openapi.yaml)
> (`GET /users`, `GET /users/{id}`, `PATCH /users/{id}/status`, `UserListResponse` + `PageMeta` +
> `StatusUpdateRequest`). Where prose and contract disagree, **the contract wins** — such conflicts are
> listed under [Open Questions / contract notes](#9-open-questions--contract-notes) rather than silently
> resolved.
>
> **Doc altitude (hub [ADR 0004](../../../vcare-hub/adr/0004-doc-altitude-split.md)).** This is a SCOPED
> service doc — Identity's own admin surface only. Platform-altitude context (NFR/SLO, capacity model,
> deployment topology, cross-service data ownership) lives in the hub and is linked, never copied.
>
> **Status is `approved`** — every decision was pre-resolved in [brainstorm.md](./brainstorm.md). The
> two contract/design observations below are **non-blocking** (resolved autonomously within CLAUDE.md and
> the existing seams); none needs a human decision. Ready for Implementation.

---

## 1. Overview

### What the module owns
The admin/account-administration surface over the existing `users` table, plus the new append-only
`user_status_events` audit table and the single status-transition seam.

| Endpoint | Job | Auth |
|---|---|---|
| `GET /users` | Cursor-paginated list of all users. | `authenticate` + **admin only** |
| `GET /users/:id` | One user's public profile. | `authenticate` + **admin or owner** |
| `PATCH /users/:id/status` | Admin account-status transition; **`→suspended` revokes ALL sessions**; writes one audit row. | `authenticate` + **admin only** + `idempotency` |

Plus the cross-module **service seam** `UserStatusService.changeStatus(...)` — the single all-or-nothing
status transition consumed by BOTH this module's admin `PATCH` (`source='public'`) and module 6's
`PATCH /internal/users/:id/status` (`source='internal'`, Integration Cases 1 & 3). Keeping the flip +
session-revoke + audit-write in one place is what keeps those cases correct. It is a seam, **not** an
endpoint.

### Key principles
- **RBAC deny-by-default (§14).** List + status change are **admin-only** (`restrictTo('admin')`).
  Get-by-id is **admin-or-owner**, resolved **server-side** in the service (`caller.userId === :id` OR
  `caller.role === 'admin'`), never from client input. `restrictTo('admin')` alone is wrong for get-by-id
  (it would block an owner reading their own profile).
- **Suspension revokes ALL refresh tokens** in the SAME transaction as the status flip
  ([ADR 0002](../adr/0002-rotating-refresh-tokens-and-session-revocation.md); the security half of Integration
  Case 3 — must not half-apply).
- **Every transition writes exactly one `user_status_events` row** inside the same transaction
  ([ADR 0004](../adr/0004-account-status-audit-table.md)): `from`/`to`/`reason`/`actor`/`source`. `actor`
  and `source` are resolved **server-side**, never from client input.
- **Cursor pagination only** (§9): `cursor, limit (default 20, max 100), sortBy (created_at),
  sortOrder (desc)`; `sendPaginated` envelope. Keyed on `(created_at, id)` for a stable tiebreak.
- **Idempotency** on the `PATCH` (§10). The body carries no secret, so replaying the cached response is
  safe (unlike the auth/session token-minting flows exempted by
  [ADR 0008](../adr/0008-idempotency-excludes-secret-minting-auth-flows.md)).
- **`:id` is the internal user id** (matches the JWT `user_id`/`sub`), typed `integer int64` in the
  contract.
- **One error envelope** (§15).

### Dependencies on other modules (seams — never another module's repository, §5)
| Seam (owner module) | Signature | Why users needs it |
|---|---|---|
| `SessionService.revokeAllForUser` (owner: `sessions`) | `revokeAllForUser(userId: number, conn?: Knex): Promise<number>` | On `→suspended`, kill every live refresh token **inside** the status transaction (ADR 0002 / Integration Case 3). Consumed with the module's `trx`. |
| `UserReaderService.findActiveById` (owner: `auth`, which owns `users`) | `findActiveById(id: number, conn?: Knex): Promise<UserEntity \| null>` | Resolve the admin caller's `public_id` for the audit `actor` (the JWT carries only the internal id — see [note 1](#9-open-questions--contract-notes)). |

**Owner of `users` reads/writes for admin.** The `users` module is the natural owner of admin
list/reads and the status write of the `users` table (alongside `auth`'s self-service reads). It adds
`listUsers`, `updateStatus`, and `insertStatusEvent` to the **existing** `app/auth/repository/user.repository.ts`
(which already owns the `users` table and exports functions taking `conn: Knex = db`) plus a small
`user-status-event.repository.ts` — the dev picks the acyclic split; both live under the `users` module's
service. `UserStatusService` depends on `SessionService` and `UserReaderService` via DI (no cycle:
`UserStatusService → SessionService → UserReaderService → userRepository`).

Reused scaffold (do not reinvent): `lib/auth/authenticate.ts` (`authenticate`, `req.user`),
`lib/auth/restrict-to.ts` (`restrictTo`), `lib/auth/errors.ts` (`UnauthenticatedError`, `ForbiddenError`),
`app/auth/dto/user-response.dto.ts` (`UserResponseDto.from`), `app/auth/entity/user.entity.ts`,
`lib/http/pagination/{parse-query,cursor-pagination}.ts` (`parsePaginationQuery`, `PaginationMeta`),
`lib/http/response.ts` (`sendSuccess`, `sendPaginated`), `lib/idempotency/idempotency.ts`,
`lib/error/AppError.ts`, `lib/di/*`, `app/auth/enums.ts` (`Status`).

---

## 2. Database schema

One **new** append-only migration (raw SQL via `knex.raw` per the **`write-migration`** skill;
`TIMESTAMPTZ` UTC; named FK + covering index; each index commented with the query path it serves). The
`users` and `refresh_tokens` tables are unchanged — this module only reads/updates them.

### 2.1 New migration — `create_user_status_events`

File: `src/migrations/20260728120005_create_user_status_events.ts` (append-only; timestamp after the
existing `..._create_email_verifications`; `..._120004` is reserved for module 4's `password_resets`).
Only dependency is `users(id)` (migration `..._120001`). Matches
[data-model.md § `user_status_events`](../architecture/data-model.md#user_status_events) and
[ADR 0004](../adr/0004-account-status-audit-table.md) exactly.

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL PRIMARY KEY` | Internal PK. |
| `user_id` | `BIGINT NOT NULL` | Subject of the transition. FK below. Critical column — no default. |
| `from_status` | `VARCHAR(20) NOT NULL CHECK (from_status IN ('pending','active','suspended','rejected'))` | Status before the change. Values match `Status` in `app/auth/enums.ts`. |
| `to_status` | `VARCHAR(20) NOT NULL CHECK (to_status IN ('pending','active','suspended','rejected'))` | Status after the change. |
| `reason` | `VARCHAR(500)` | Nullable; the optional `StatusUpdateRequest.reason` (rejection/suspension note). |
| `actor` | `VARCHAR(255) NOT NULL` | Admin `public_id` (public path) or `'care-service'` (internal path). Resolved server-side, never from client input. No default. |
| `source` | `VARCHAR(20) NOT NULL CHECK (source IN ('public','internal'))` | Which surface drove the change. No default. |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | Event time; the history sort key. |

**Constraints & indexes**
- `CONSTRAINT fk_user_status_events_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`.
- `CREATE INDEX idx_user_status_events_user_id ON user_status_events (user_id, created_at);`
  — a single user's transition history, newest first (equality on `user_id`, range/sort on `created_at`);
  also covers the FK (Postgres does not auto-index FKs, §7). Composite order = equality col then range col
  (§7).

There is **no `public_id`** on this table (audit rows are never externally addressed) and **no
soft-delete** (append-only; ADR 0004). No enum-like column lacks a `CHECK`.

### 2.2 No change to `users`
`users.status` already exists (`VARCHAR(20) NOT NULL CHECK (status IN (...))`) with `idx_users_status`
for admin/list filtering. `updateStatus` writes it and bumps `updated_at`; no migration needed.

---

## 3. API contract

Envelope everywhere (§15): success `{ success:true, data, meta? }`, error
`{ success:false, error:{ code, message, correlationId } }`. `:id` is the **internal** user id
(`integer int64`, `minimum 1` in the contract). All three routes require a valid **user** access cookie
(`cookieAuth`); none is an `/internal/*` route (module 6).

### 3.1 `GET /users` — list users (admin)
- **Auth:** `authenticate` → `restrictTo('admin')`. A non-admin authenticated caller → `403 Forbidden`.
- **Middleware:** `authenticate`, `restrictTo('admin')` (a read; no idempotency).
- **Query params** (cursor pagination, §9; parsed by `parsePaginationQuery` with an `allowedSortBy`
  whitelist of `['created_at']`):
  | Param | Rule | Default |
  |---|---|---|
  | `cursor` | opaque string from a prior `meta.nextCursor` (encodes `created_at` + `id`, see §4.4). | — |
  | `limit` | integer, `1 ≤ limit ≤ 100`; out-of-range clamped. | `20` |
  | `sortBy` | whitelisted to `created_at` (any other value falls back to `created_at`). | `created_at` |
  | `sortOrder` | `asc` \| `desc`. | `desc` |
- **Behaviour:** `UsersService.listUsers(params)` → `userRepository.listUsers(params)` runs a single
  keyset query over **live** rows (`WHERE deleted_at IS NULL`) fetching `limit + 1` to compute `hasMore`.
- **Response:** `200` `UserListResponse` — `{ success:true, data: User[], meta: PageMeta }` via
  `sendPaginated`. Each `User` is `UserResponseDto.from(entity)` (never the password hash). `meta` =
  `{ nextCursor, hasMore, count }`.
- **Status / errors:** `200` ok · `401 Unauthenticated` (no/invalid access cookie) · `403 Forbidden`
  (authenticated non-admin).
- **Header:** none.

### 3.2 `GET /users/:id` — get a user by id (admin or owner)
- **Auth:** `authenticate`. **Ownership-or-admin is resolved in the SERVICE**
  (`caller.userId === :id` OR `caller.role === 'admin'`), never from client input. `restrictTo` is **not**
  used here (it is role-only and would block an owner).
- **Middleware:** `authenticate` only.
- **Request:** path param `id` (internal id).
- **Behaviour:** `UsersService.getById(caller, targetId)`:
  1. If `caller.userId === targetId` → load the caller's own row; `404` only if the row is gone
     (soft-deleted account whose token still lives).
  2. Else if `caller.role === 'admin'` → load `targetId`; `404 NotFound` if no live row.
  3. Else → `403 Forbidden`. **Authorization is decided before existence is revealed to a non-owner
     non-admin** (a stranger gets `403`, not `404`, so ids are not enumerable).
- **Response:** `200` `UserResponse` — `{ success:true, data: User }` (`UserResponseDto.from`).
- **Status / errors:** `200` ok · `401 Unauthenticated` · `403 Forbidden` (authenticated, neither owner
  nor admin) · `404 NotFound` (owner/admin targeting a non-existent/soft-deleted live user).
- **Header:** none.

### 3.3 `PATCH /users/:id/status` — change a user's status (admin)
- **Auth:** `authenticate` → `restrictTo('admin')`. Only an admin may transition another account's status
  (§13 rule 7). A non-admin → `403 Forbidden`.
- **Middleware:** `authenticate` → `restrictTo('admin')` → `idempotency({strict:true})`.
- **Request body:** `StatusUpdateRequest` (`validateBody(StatusUpdateRequestDto, req.body)`):
  | Field | class-validator | Notes |
  |---|---|---|
  | `status` | `@IsEnum(Status)` (required) | target status ∈ `pending \| active \| suspended \| rejected`. |
  | `reason` | `@IsOptional() @IsString() @MaxLength(500)` | optional audit note stored on the event row. |
- **Behaviour:** the controller resolves `actor` **server-side** (the admin's `public_id`, see
  [note 1](#9-open-questions--contract-notes)) and calls
  `UserStatusService.changeStatus(targetId, body.status, body.reason ?? null, actor, 'public')`
  (algorithm in §4.1). Returns the updated user.
- **Response:** `200` `UserResponse` — `{ success:true, data: User }` (`UserResponseDto.from` of the
  post-transition row).
- **Status / errors:** `200` ok · `400 IdempotencyKeyRequired` (missing `Idempotency-Key`) ·
  `400 ValidationError` (bad/missing `status`, over-long `reason`) · `400 InvalidStatusTransition`
  (target is already in the requested status — a no-op, no audit row written) · `401 Unauthenticated` ·
  `403 Forbidden` (non-admin) · `404 NotFound` (`:id` is not a live user / is soft-deleted).
- **Header:** `Idempotency-Key` **required**.

---

## 4. Business rules (unit-test each — §12/§13)

### 4.1 `UserStatusService.changeStatus` algorithm (the shared seam — spelled out)

```
changeStatus(
  targetId: number,
  toStatus: Status,
  reason: string | null,
  actor: string,          // admin public_id (public) OR 'care-service' (internal) — resolved by the CALLER, never from client input
  source: 'public' | 'internal',
  conn: Knex = db,
): Promise<UserEntity>
```

1. **Load target.** `target = userReader.findActiveById(targetId, conn)` (or `userRepository.findById`).
   If `null` (missing or soft-deleted) → throw `UserNotFoundError` (`404`). No write.
2. **No-op guard.** If `target.status === toStatus` → throw `InvalidStatusTransitionError` (`400`).
   Nothing changes; **no** audit row is written (a same-status "transition" is not an event). Otherwise the
   matrix is permissive: any `from → to` between distinct statuses is allowed (e.g. admin may reactivate a
   `suspended`/`rejected` account to `active`, or move `pending → active`/`rejected`). No hard-coded
   allow-list — the domain treats admins as trusted for account state (§13 rule 4/7).
3. **One transaction** (`trx = await conn.transaction()`; the service owns it; repos take `trx`):
   - `userRepository.updateStatus(targetId, toStatus, trx)` — `UPDATE users SET status = ?,
     updated_at = NOW() WHERE id = ? AND deleted_at IS NULL`.
   - **If `toStatus === 'suspended'`** → `await sessionService.revokeAllForUser(targetId, trx)` — every
     live refresh token is revoked in the **same** trx as the flip (ADR 0002 / Integration Case 3; it must
     not half-apply). Other transitions do **not** touch sessions.
   - `statusEventRepository.insertStatusEvent({ user_id: targetId, from_status: target.status,
     to_status: toStatus, reason, actor, source }, trx)` — exactly **one** append-only row (ADR 0004).
   - `commit` (rollback + rethrow on any error — the flip, revoke, and audit row are all-or-nothing).
4. **Return** the updated `UserEntity` (re-read within `trx` or construct from `target` + `toStatus`) for
   the controller to map via `UserResponseDto.from`.

`actor` and `source` are **parameters resolved by the caller server-side**, never read from the request
body: the public controller passes the admin's `public_id` + `'public'`; module 6 passes `'care-service'`
+ `'internal'`. This is the single seam that makes Integration Cases 1 (verify → `active`/`rejected`) and
3 (suspend → revoke-all) share one correct implementation.

### 4.2 Ownership resolution (`getById`)
Resolved from `req.user` (the verified JWT), never from body/query (§14):
`caller.userId === targetId` → owner (allowed); else `caller.role === 'admin'` → allowed; else
`403 Forbidden`. Existence (`404`) is only checked **after** the owner/admin decision, so a non-owner
non-admin never learns whether an id exists.

### 4.3 List projection & live-only
`listUsers` selects the explicit `USERS_COLUMNS` (never `SELECT *`, §7) over `WHERE deleted_at IS NULL`
only. The response strips `password_hash` (it is not in `UserResponseDto`). No N+1 — one query per page.

### 4.4 Cursor keyset — `(created_at, id)` tiebreak
The list is a stable keyset on the composite `(created_at, id)`:
`ORDER BY created_at <dir>, id <dir>`, and for a `cursor` the predicate is the row-wise comparison
`(created_at, id) < (:c_created_at, :c_id)` for `desc` (or `>` for `asc`). Fetch `limit + 1`;
`hasMore = rows.length > limit`; `nextCursor` encodes the last returned row's `(created_at, id)` (opaque,
e.g. base64 of `created_at.toISOString()|id`); `count` = items returned. The shared single-column
`applyCursorPagination` helper cannot express the `id` tiebreak, so `listUsers` implements the composite
keyset in the repository and returns a `PaginationMeta`-shaped `{ nextCursor, hasMore, count }` consumed
by `sendPaginated` (see [note 2](#9-open-questions--contract-notes)). `parsePaginationQuery` is still
reused for `limit`/`sortBy`/`sortOrder`/`cursor` parsing.

### 4.5 Rules to unit-test
1. **Admin-only list.** `GET /users` with `caller.role !== 'admin'` → `403 Forbidden` (guard, no query
   run); an admin → `200` with a page.
2. **Owner-or-admin get.** `GET /users/:id` with `caller.userId === :id` → `200` (own profile);
   `caller.role === 'admin'` on any live `:id` → `200`; a non-owner non-admin → `403`; owner/admin on a
   non-existent/soft-deleted `:id` → `404`.
3. **Admin-only status.** `PATCH /users/:id/status` with a non-admin caller → `403 Forbidden`; the
   service is never entered.
4. **Suspension revokes ALL sessions atomically.** `changeStatus(id, 'suspended', ...)` calls
   `sessionService.revokeAllForUser(id, trx)` **within the same trx** as the `users.status` flip and the
   audit insert; if the audit insert (or revoke) throws, the trx rolls back and `users.status` is
   unchanged (all-or-nothing). A non-suspend transition does **not** call `revokeAllForUser`.
5. **Exactly one audit row, correct fields.** A successful transition writes **one** `user_status_events`
   row with `from_status = previous`, `to_status = requested`, the passed `reason`, `actor`, and `source`
   (`'public'`+admin `public_id` on the endpoint path; `'internal'`+`'care-service'` on the module-6
   path). No audit row on the no-op/404 paths.
6. **Same-status → 400, no write.** `changeStatus(id, current, ...)` throws `InvalidStatusTransitionError`
   (`400`); `users.status` and `user_status_events` are untouched.
7. **Status change on a soft-deleted/absent user → 404.** `findActiveById` returns `null` →
   `UserNotFoundError` (`404`); no trx opened.
8. **Cursor pagination correctness.** With `N > limit` rows, the first page returns `limit` items,
   `hasMore = true`, and a `nextCursor`; following it returns the next slice with **no overlap and no
   gap**, even when two rows share the same `created_at` (the `id` tiebreak disambiguates). The last page
   returns `hasMore = false`, `nextCursor = null`.
9. **`actor`/`source` are server-resolved.** A `StatusUpdateRequest` body containing extra fields (e.g. a
   forged `actor`/`source`/`X-User-Id`) is ignored; the persisted `actor`/`source` come only from the
   controller/service arguments.
10. **Response strips the hash.** `UserResponse`/`UserListResponse` never contain `password_hash`
    (`UserResponseDto` has no such field).

### 4.6 Transaction & seam ownership (§8)
The **service** owns the transaction (`conn.transaction()`), commits/rolls back, and passes `trx` into
`updateStatus`, `revokeAllForUser`, and `insertStatusEvent`; repositories never open their own trx and
never `SELECT *`. Because every repo/seam takes `conn: Knex = db`, module 6 can call
`changeStatus(..., 'internal', ...)` **inside its own** service-token-guarded flow with identical
all-or-nothing semantics.

---

## 5. Module skeleton (files to create / modify — §5/§17 order)

**Create — migration (new, append-only):**
```
src/migrations/20260728120005_create_user_status_events.ts   # raw SQL: table + CHECKs + fk_user_status_events_user_id + idx_user_status_events_user_id (user_id, created_at)
```

**Create — module `app/users/`:**
```
src/app/users/
  entity/user-status-event.entity.ts        # plain class, constructor(Partial<...>); no DB knowledge
  dto/status-update-request.dto.ts           # StatusUpdateRequestDto: @IsEnum(Status) status; @IsOptional @IsString @MaxLength(500) reason
  service/user-status.service.ts             # @injectable() UserStatusService.changeStatus(...) — the shared seam (§4.1); injects SessionService + UserReaderService
  service/users.service.ts                   # @injectable() UsersService.listUsers(params) + getById(caller, targetId) (§4.2/§4.3/§4.4)
  repository/user-status-event.repository.ts # insertStatusEvent(row, conn?) + STATUS_EVENT_COLUMNS + toEntity; never SELECT *
  controller/users.controller.ts             # @injectable(); listUsers / getById / updateStatus; validate → service → UserResponseDto → sendPaginated|sendSuccess; catch(err){next(err)}
  routes.ts                                   # GET /users, GET /users/:id, PATCH /users/:id/status; wire authenticate + restrictTo + idempotency
  errors.ts                                   # AppError instances: UserNotFoundError, InvalidStatusTransitionError (reuse lib/auth/errors for Forbidden/Unauthenticated)
  types.ts                                    # UserStatusEventRow, NewStatusEventRow, ListUsersParams, etc. (§6 — no inline types)
tests/unit/users/user-status.service.test.ts # rules 4–7, 9 (mock SessionService, repos)
tests/unit/users/users.service.test.ts       # rules 1, 2, 8, 10
tests/integration/users.test.ts              # admin list (pagination), owner/admin/403/404 get, admin status change (suspend → sessions revoked + audit row), same-status 400, soft-deleted 404
```

**Modify:**
```
src/app/auth/repository/user.repository.ts   # + listUsers(params, conn?) [(created_at,id) keyset, live-only] + updateStatus(id, toStatus, conn?) [SET status, updated_at WHERE id AND deleted_at IS NULL]
src/lib/di/tokens.ts                          # + UserStatusService, UsersService, UsersController
src/lib/di/container.ts                        # register UserStatusService, UsersService, UsersController (users module block)
src/routes.ts                                  # mount usersRoutes (declares /users sub-paths)
docs/INDEX.md                                  # add the users module row
docs/service-card.md                           # flag: endpoints (/users list/get/status) + user_status_events table added — hub re-syncs (do not hand-copy)
```

### 5.1 Repository surface
Exported functions, each `conn: Knex = db`; explicit column consts; never `SELECT *`.

| Function (repo) | SQL shape | Index used |
|---|---|---|
| `listUsers(params, conn?): Promise<UserEntity[]>` (`user.repository.ts`) | `SELECT <USERS_COLUMNS> WHERE deleted_at IS NULL [AND (created_at,id) <op> (cursor)] ORDER BY created_at <dir>, id <dir> LIMIT ?+1` | `idx_users_status`/PK order via `(created_at,id)` scan; `created_at` sort |
| `updateStatus(id, toStatus, conn?): Promise<number>` (`user.repository.ts`) | `UPDATE users SET status = ?, updated_at = NOW() WHERE id = ? AND deleted_at IS NULL` | PK |
| `insertStatusEvent(row, conn?): Promise<UserStatusEventEntity>` (`user-status-event.repository.ts`) | `INSERT INTO user_status_events (...) RETURNING <cols>` | — |

`findById` (existing, live-only) is reused for the target load; the admin's own row for `actor` resolution
goes through `UserReaderService.findActiveById`.

### 5.2 Service surface
| Method | Kind | Notes |
|---|---|---|
| `UserStatusService.changeStatus(targetId, toStatus, reason, actor, source, conn?)` | **shared seam** | §4.1; the single transition point reused by module 6. Returns `UserEntity`. |
| `UsersService.listUsers(params, conn?): Promise<{data: UserEntity[]; meta: PaginationMeta}>` | endpoint | keyset list (§4.4); no authz (route enforces admin). |
| `UsersService.getById(caller, targetId, conn?): Promise<UserEntity>` | endpoint | owner-or-admin (§4.2) then load; `403`/`404`. |

### 5.3 Routes (`app/users/routes.ts`)
One `usersRoutes` Router mounted at `/` (or `/users`) in `src/routes.ts`; controller resolved lazily from
DI (`container.resolve(TOKENS.UsersController)`), matching the auth/sessions router pattern.
```
usersRoutes.get("/users", authenticate, restrictTo("admin"), listUsers)
usersRoutes.get("/users/:id", authenticate, getById)
usersRoutes.patch("/users/:id/status", authenticate, restrictTo("admin"), idempotency({strict:true}), updateStatus)
```

---

## 6. Error codes

Stable `AppError` instances (name = `code` in the envelope, §15). Auth-infra errors are reused from
`src/lib/auth/errors.ts`; the two module-specific ones live in `src/app/users/errors.ts`.

| ErrorName (`code`) | HTTP | Source | When |
|---|---|---|---|
| `ValidationError` | 400 | `lib/validation` | `StatusUpdateRequest` fails validation (missing/invalid `status`, over-long `reason`). |
| `InvalidStatusTransition` | 400 | `app/users/errors.ts` | Target is already in the requested status (no-op; no audit row). |
| `IdempotencyKeyRequired` | 400 | `lib/idempotency` | `Idempotency-Key` header missing on `PATCH /users/:id/status`. |
| `Unauthenticated` | 401 | `lib/auth/errors.ts` | No/invalid access cookie. |
| `Forbidden` | 403 | `lib/auth/errors.ts` | Authenticated but not permitted (non-admin on list/status; neither owner nor admin on get). |
| `UserNotFound` | 404 | `app/users/errors.ts` | `:id` is not a live user (absent or soft-deleted) on get/status. |

Declarations (wording stable):
```ts
export const UserNotFoundError = new AppError("User not found", 404, "UserNotFound");
export const InvalidStatusTransitionError = new AppError("User is already in that status", 400, "InvalidStatusTransition");
```
Reused: `UnauthenticatedError` (401, `Unauthenticated`), `ForbiddenError` (403, `Forbidden`) from
`lib/auth/errors.ts`; `ValidationError`/`IdempotencyKeyRequired` from the shared validation/idempotency
middleware.

---

## 7. Security

- **RBAC + ownership, deny-by-default (§14).** List and status change require `restrictTo('admin')`;
  get-by-id is owner-or-admin resolved **server-side** from `req.user`, never from client input. The
  `rbac-ownership-guard` skill governs this: role from the verified JWT, ownership computed server-side,
  `403` before existence disclosure to strangers.
- **`actor` / `source` are server-resolved (never client-supplied).** The public path derives `actor`
  from the admin's verified identity (`public_id`); the internal path (module 6) uses `'care-service'`.
  The request body cannot influence either — consistent with the never-trust-`X-User-Id` rule.
- **Suspension is security-critical and atomic.** `→suspended` revokes every live refresh token in the
  same transaction as the status flip (ADR 0002), so a suspended account's live sessions die immediately;
  a partial apply is impossible (rollback on any failure).
- **Audit trail (ADR 0004).** Every transition is recorded append-only with who/what/why/when, inside the
  transaction, so the audit can never silently disagree with `users.status`.
- **Idempotency** guards the state-changing `PATCH` (§10); the body carries no secret, so replaying the
  cached response is safe (contrast the token-minting flows exempted by ADR 0008).
- **No secret leakage.** Responses use `UserResponseDto` (no `password_hash`); logs never include hashes,
  tokens, or bodies (§8). `helmet` + CORS are applied app-wide at bootstrap.
- **Rate limiting.** These admin routes are outside the §14 rate-limit list (login/registration/
  password-reset/token-exchange); admin access is already gated by RBAC. No new limiter is added here.
- **Password hashing** (argon2id; bcrypt ≥12 only as a documented fallback) is owned by `auth`; this
  module never touches credentials.

---

## 8. Out of scope (this module)

- **The `/internal/*` transport** — `PATCH /internal/users/:id/status` and `GET /internal/users?ids=`
  (module 6, Integration Cases 1–3) and the service-token exchange. Module 6 **calls**
  `UserStatusService.changeStatus(..., source='internal', actor='care-service', conn)` — the transition
  logic and the `user_status_events` audit are shipped **here**; module 6 owns only the service-token
  guard, `X-User-Id` rejection, and the batch-hydrate query.
- **Self-service profile** — `GET/PATCH /auth/me` (auth, module 1 — done). This module never edits
  profile fields, only account `status`.
- **The refresh-token lifecycle** — rotation, reuse detection, the session list/revoke endpoints, and the
  `revokeAllForUser` primitive itself (sessions, module 2). This module **consumes** `revokeAllForUser`;
  it does not implement it.
- **Email verification / password flows** — modules 3 & 4.
- **Clinical/marketplace domain, payments, notifications** — Care and the platform (§18). Notifying a user
  of a suspension/rejection is an async concern that must never block the status change.
- **Hard delete / GDPR erasure of `user_status_events`** — the audit table is append-only by design
  (ADR 0004); retention/erasure is an operations concern, not this request-path module.

Platform-altitude concerns (NFR/SLO, capacity/argon2 budget, deployment topology, cross-service data
ownership) live in the hub and this service's [capacity](../architecture/capacity.md) /
[integration](../architecture/integration.md) shards — referenced, not restated.

---

## 9. Open questions / contract notes

No **blocking** open questions — every decision was pre-resolved in [brainstorm.md](./brainstorm.md). Two
non-blocking design/contract observations are recorded for traceability (the contract remains source of
truth; neither needs a human decision):

1. **Audit `actor` for the public path — resolved via a read, not the JWT.** [ADR 0004](../adr/0004-account-status-audit-table.md)
   and [data-model.md](../architecture/data-model.md) specify `actor = admin public_id` for the
   `source='public'` path, but the access-token JWT (`AuthUser`) carries only the **internal** `userId`
   (plus `role`/`status`) — not `public_id`. Resolved autonomously within existing seams: the
   `UsersController` looks up the admin's `public_id` via `UserReaderService.findActiveById(caller.userId)`
   (a `403`-gated admin whose valid JWT guarantees a live row) and passes it as `actor` to
   `changeStatus`. `changeStatus` stays pure — `actor` is a pre-resolved string. Cost is one extra
   indexed read on a rare admin action (negligible). No contract change; no human decision.
2. **Composite `(created_at, id)` cursor vs the single-column shared helper.** §9/brainstorm decision 4
   require a **stable** `(created_at, id)` tiebreak, but `lib/http/pagination/applyCursorPagination` keys
   on a single column only and would risk skip/duplicate on equal `created_at` at a page boundary.
   Resolved autonomously: `userRepository.listUsers` implements the composite keyset directly and returns
   a `PaginationMeta`-shaped `{ nextCursor, hasMore, count }` for `sendPaginated`; `parsePaginationQuery`
   is still reused for param parsing. The contract's `PageMeta`
   (`nextCursor`/`hasMore`/`count`) is unchanged; the `cursor` string is opaque (encodes both keys), so
   this is a transparent implementation detail. (An optional future refactor could generalize the shared
   helper to composite keysets — deferred to [future.md](../architecture/future.md), non-blocking.)

---

## 10. As-built notes

_Implemented 2026-07-28 (`/develop`, combined build+test)._

**Migration.** `src/migrations/20260728120005_create_user_status_events.ts` — raw SQL exactly per §2.1 /
data-model / ADR 0004: `BIGSERIAL` PK, `user_id BIGINT NOT NULL`, `from_status`/`to_status`/`source`
CHECKs, nullable `reason(500)`, `actor(255) NOT NULL`, `created_at TIMESTAMPTZ DEFAULT NOW()`; named FK
`fk_user_status_events_user_id … ON DELETE CASCADE`; covering `idx_user_status_events_user_id
(user_id, created_at)`. No `public_id`, no soft-delete. `users`/`refresh_tokens` unchanged.

**Files created.** `app/users/`: `entity/user-status-event.entity.ts`, `types.ts`,
`errors.ts` (`UserNotFoundError` 404, `InvalidStatusTransitionError` 400),
`dto/status-update-request.dto.ts`, `repository/user-status-event.repository.ts` (`insertStatusEvent`
+ `STATUS_EVENT_COLUMNS`), `service/user-status.service.ts` (the shared seam),
`service/users.service.ts`, `controller/users.controller.ts`, `routes.ts`.
New lib helper `lib/http/pagination/keyset-cursor.ts` (composite `(created_at, id)` opaque cursor codec —
resolves §9 note 2; the single-column `applyCursorPagination` cannot express the `id` tiebreak).

**Files modified.** `app/auth/repository/user.repository.ts` (+ `listUsers` composite keyset, live-only,
`limit+1`, never `SELECT *`; + `updateStatus`); `lib/di/tokens.ts` + `lib/di/container.ts`
(`UserStatusService`, `UsersService`, `UsersController` registered as singletons); `src/routes.ts`
(mount `usersRoutes` at `/`).

**Deviations / decisions.**
- Repository `listUsers` returns `UserEntity[]` (up to `limit+1`, per §5.1 explicit signature); the
  SERVICE computes `hasMore`/`nextCursor`/`count` (§5.2, §4.4) — repo decodes the cursor for the WHERE,
  service encodes `nextCursor`. Both use the shared `keyset-cursor` codec. (§4.4 line reading "the
  repository … returns a PaginationMeta-shaped …" is satisfied at the service boundary; the split keeps
  the repo pure data-access and makes rule-8 unit-testable with a mocked repo.)
- `changeStatus` returns the post-transition entity constructed from `target` + `toStatus` (§4.1 step 4
  "construct from target" option) rather than a re-read, avoiding an extra query.
- Admin-only guards (rules 1 & 3) are enforced by `restrictTo('admin')` middleware and verified in the
  integration suite (they are route-level, not service-level); the service unit suites cover the
  genuinely service-side rules (2, 4–10).

**Outcome.** `npm run typecheck` clean (src + tests, incl. the integration file). `npm test` GREEN —
**180 passed / 180** (2 new users suites = **16** unit tests; the **164** prior tests all still pass).
Integration suite `tests/integration/users.test.ts` (15 cases) is written and type-checks; it requires
live Postgres + Redis to execute (`docker compose up -d postgres redis && npm run migrate &&
npm run test:integration`).

### Review fixes — `review-20260728-1710.md` (2026-07-28)

- **[High] Integration preconditions.** `makeUser` seeds `pending` (register never promotes), but two
  cases assumed `active`. Fixed against the REAL behavior (no app change):
  - Suspend case (`tests/integration/users.test.ts`): now promotes the target to `active` via a raw
    `UPDATE` (no audit row) so it exercises a genuine `active → suspended` transition — asserts
    `from_status = 'active'` and exactly one audit row (the suspend).
  - No-op case: reworked to cover rules 5 & 6 correctly — first a real `pending → active` (200, one audit
    row, `from_status = 'pending'`), then the same-status `active → active` no-op → `400
    InvalidStatusTransition` with **no new** audit row (count stays 1).
- **[Medium] Keyset cursor microsecond precision.** The cursor no longer truncates `created_at` to JS
  `Date` millisecond precision. `userRepository.listUsers` now selects a raw full-precision
  `created_at_cursor` (`to_char(created_at AT TIME ZONE 'UTC', '…US"Z"')`) alongside the row and returns
  `ListUsersRow[]` (`{entity, createdAtCursor}`); `UsersService.listUsers` encodes `nextCursor` from that
  raw microsecond string (never `entity.createdAt`); `encodeKeysetCursor` takes a `string`. The decode side
  already bound the cursor verbatim in `(created_at, id) < (?, ?)`, so the boundary now round-trips the
  exact instant — two rows in the same millisecond but different microseconds are no longer skipped. Unit
  assertion in `users.service.test.ts` updated to the corrected behavior (asserts the micro string
  round-trips, and that it is NOT the ms-truncated ISO).
- **[Low] Non-numeric `:id` → 500.** `UsersController` now parses `:id` via `parseUserIdParam` (positive
  integer; `400 ValidationError` before any DB read) on `getById` and `updateStatus`, so `GET /users/abc`
  / `PATCH /users/abc/status` never reach a `id = 'NaN'::bigint` cast. New integration cases cover both.
- **[Low] Contract drift.** `contracts/openapi.yaml`: added a reusable `IdempotencyKey` header parameter
  referenced by `PATCH /users/{id}/status`; its `400` now documents all three `code`s
  (`ValidationError` / `InvalidStatusTransition` / `IdempotencyKeyRequired`); added `400 ValidationError`
  to `GET /users/{id}` for the malformed-id case.

`npm run typecheck` clean; `npm test` GREEN (**200 passed / 200** unit). The integration suite still
requires live Postgres + Redis to execute (unchanged precondition).
