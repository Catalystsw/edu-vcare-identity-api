---
title: "Internal (Service-to-Service) — Spec"
owner: identity-team
service: identity-service
module: internal
status: approved
diataxis: reference
last_verified: 2026-07-28
tags: [internal, spec, module, user-story-2, service-token, s2s, integration]
related: [brainstorm, integration, security, cross-service-integration, users]
---

# Internal (Service-to-Service) — Spec

**User Story 2, module 6 of 6 (last).** The network-isolated `/internal/*` surface that Care calls. Owns
the **service-token exchange** and the two service-only user operations (**batch hydrate** + **status
change**). Reuses the existing `lib/service-auth/*` scaffold (`issueServiceToken`/`verifyServiceToken`,
`requireServiceToken`) and **module 5's `UserStatusService.changeStatus`** seam, so the
status-transition + session-revocation + audit logic lives in exactly one place.

> **Source of truth.** This spec MIRRORS [`contracts/openapi.yaml`](../../contracts/openapi.yaml)
> (`POST /internal/auth/token`, `GET /internal/users`, `PATCH /internal/users/{id}/status`;
> `ServiceTokenRequest`/`ServiceTokenResponse`, `UserListResponse`, `StatusUpdateRequest`, `UserResponse`;
> `ServiceUnauthorized` 401 / `ServiceForbidden` 403). Where prose and contract disagree, **the contract
> wins** — such conflicts are listed under [Open questions / contract notes](#9-open-questions--contract-notes)
> rather than silently resolved.
>
> **Doc altitude (hub [ADR 0004](../../../vcare-hub/adr/0004-doc-altitude-split.md)).** This is a SCOPED
> service doc — Identity's own `/internal/*` behavior and its token issuance only. The platform-altitude
> S2S model (the three integration cases and their opposite failure policies, cross-service data
> ownership, deployment/network topology, NFR/SLO) lives in the hub and this service's
> [integration](../architecture/integration.md) shard — linked, never copied.
>
> **Status is `approved`** — every decision was pre-resolved in [brainstorm.md](./brainstorm.md) and the
> `cross-service-integration` skill. No blocking open questions. Ready for Implementation.

---

## 1. Overview

### What the module owns
The `/internal/*` transport surface. It authenticates the **calling service** (never an end-user), then
either issues a scoped service token or performs one of the two service-only user operations. It owns **no
new table** — status changes delegate to `UserStatusService` (module 5, which owns `user_status_events`),
and batch reads go through the existing `users` repository.

| Endpoint | Job | Auth |
|---|---|---|
| `POST /internal/auth/token` | Client-credentials exchange → short-lived, scoped service token. | **none** (client_id/secret in body); rate-limited; network-isolated |
| `GET /internal/users?ids=1,2,3` | Batch-hydrate ≤100 users in one `whereIn` query (Integration Case 2). | service token + scope `internal.users:read` |
| `PATCH /internal/users/:id/status` | Set status (Case 1 `active`/`rejected`; Case 3 `suspended` → revoke-all, MUST NOT degrade). | service token + scope `internal.users:write` + `idempotency` |

### Key principles (CLAUDE.md §14 / integration.md / ADR 0005 / `cross-service-integration` skill)
- **Service tokens only; user tokens rejected.** Every `/internal/*` route except the exchange is behind
  `requireServiceToken`, which verifies the `type: 'service'` marker (`lib/service-auth/service-token.ts`)
  and **rejects a user JWT** — a stolen user cookie can never reach the internal surface (§14, unit-tested
  in §4).
- **Scope is enforced, not just captured.** A new `requireScope(scope)` middleware layered **after**
  `requireServiceToken` checks `req.service.scope` and throws `ServiceForbiddenError` (403) when the
  granted scopes do not include the route's required scope. This closes the current gap where
  `requireServiceToken` captures `req.service.scope` but nothing enforces it.
- **Never trust `X-User-Id`.** The target of a status change is always the path `:id`; any caller-supplied
  `X-User-Id` header (or `body.userId`) is ignored (§14, unit-tested).
- **No static forever-key.** The exchange issues short-lived (`SERVICE_TOKEN_TTL`, default 300s) scoped
  tokens via `issueServiceToken`; Care caches and refreshes them (ADR 0005).
- **Constant-time credential compare.** `client_id`/`client_secret` are compared with
  `crypto.timingSafeEqual` (length-guarded) so the exchange leaks no timing signal; invalid credentials
  return a **generic 401** that does not reveal which field was wrong.
- **Batch, no N+1 (§16).** `GET /internal/users` is a single `userRepository.findByIds(ids)` (`whereIn`),
  never one query per id; missing ids are simply absent. Bounded to ≤100 ids by the contract regex.
- **Suspension is atomic and must not degrade.** `PATCH …/status → suspended` delegates to
  `UserStatusService.changeStatus`, which flips status + revokes ALL refresh tokens + writes the audit row
  in **one** all-or-nothing transaction (Integration Case 3).
- **One error envelope (§15)**: `ServiceUnauthorized` 401 (missing/invalid/user token),
  `ServiceForbidden` 403 (valid token, wrong scope), `InvalidServiceCredentials` 401 (bad client creds on
  the exchange).

### Dependencies on other modules (seams — never another module's repository, §5)
| Seam (owner module) | Signature | Why internal needs it |
|---|---|---|
| `UserStatusService.changeStatus` (owner: `users`, module 5) | `changeStatus(targetId: number, toStatus: Status, reason: string \| null, actor: string, source: 'public' \| 'internal', conn?: Knex): Promise<UserEntity>` | The single all-or-nothing status transition. Module 6 calls it with `actor='care-service'`, `source='internal'` — Cases 1 & 3 share module 5's correct implementation (flip + revoke-all + audit). |
| `userRepository.findByIds` (owner: `auth`, which owns `users`) | `findByIds(ids: number[], conn?: Knex): Promise<UserEntity[]>` (**new — added by this module**) | One `whereIn` batch read for Case 2 hydration; no N+1. Added to the existing `app/auth/repository/user.repository.ts` alongside `findById`. |

Reused scaffold (do not reinvent): `lib/service-auth/service-token.ts`
(`issueServiceToken`/`verifyServiceToken`), `lib/service-auth/verify-service-token.ts`
(`requireServiceToken`, sets `req.service = {clientId, scope}`), `lib/auth/errors.ts`
(`ServiceUnauthorizedError`, `ServiceForbiddenError`), `lib/config/env.ts`
(`env.serviceAuth.clientId/clientSecret/tokenTtl`), `lib/http/rate-limit.ts` (`rateLimit`),
`lib/idempotency/idempotency.ts` (`idempotency`), `lib/validation` (`validateBody`),
`lib/http/response.ts` (`sendSuccess`), `app/auth/dto/user-response.dto.ts` (`UserResponseDto.from`),
`app/auth/enums.ts` (`Status`), `lib/error/AppError.ts`, `lib/di/*`, `pkg/utils/time.ts` (`toMs`).

---

## 2. Database schema

**No new table, no migration.** This module is pure transport. It reads the existing `users` table (via
the new `findByIds`, live-only) and delegates every write to module 5's `UserStatusService`, which owns
the `user_status_events` audit table and the `users.status` update. Service tokens are **stateless**
(RS256 JWTs signed with `SERVICE_JWT_PRIVATE_KEY`); there is no server-side token store, so nothing to
persist.

The new `findByIds` read is index-backed by the `users` primary key (`WHERE id = ANY(?)`); no new index is
required. See module 5's spec/`data-model.md` for `user_status_events` and module 1's for `users`.

---

## 3. API contract

Envelope everywhere (§15): success `{ success:true, data, meta? }`, error
`{ success:false, error:{ code, message, correlationId } }`. `:id` is the **internal** user id
(`integer int64`, `minimum 1`). All three routes live under the network-isolated `/internal` prefix
(served by the internal-scheme ALB — [operations.md](../architecture/operations.md); network isolation is
infra, out of scope here). The router mounts at `/internal`; the app-wide `/api` prefix
([app.ts](../../src/app.ts)) applies to all modules equally.

### 3.1 `POST /internal/auth/token` — service-token exchange (client-credentials)
- **Auth:** **none** — this IS the credential exchange (no `requireServiceToken`; a caller has no token
  yet). Protected by rate limiting + network isolation instead (ADR 0005).
- **Middleware:** `rateLimit("service-token", { windowMs: toMs("1m"), max: 30, keyBy: byIp })` only. **No
  `idempotency`** — token minting is a secret-generating flow exempt from idempotency
  ([ADR 0008](../adr/0008-idempotency-excludes-secret-minting-auth-flows.md); each call must mint a fresh
  token).
- **Request body:** `ServiceTokenRequest` (`validateBody(ServiceTokenRequestDto, req.body)`):
  | Field | class-validator | Notes |
  |---|---|---|
  | `grant_type` | `@Equals('client_credentials')` (required) | Only the client-credentials grant is supported. Any other value → `400 ValidationError`. |
  | `client_id` | `@IsString() @IsNotEmpty()` (required) | Calling service's `SERVICE_CLIENT_ID`. |
  | `client_secret` | `@IsString() @IsNotEmpty()` (required) | Calling service's `SERVICE_CLIENT_SECRET`. Never logged. |
- **Behaviour:** `ServiceTokenService.exchange(dto)`:
  1. Constant-time compare `dto.client_id` against `env.serviceAuth.clientId` **and** `dto.client_secret`
     against `env.serviceAuth.clientSecret` (both via `crypto.timingSafeEqual`, length-guarded — see §4.1).
     Any mismatch → throw `InvalidServiceCredentialsError` (`401`, generic).
  2. On match → `issueServiceToken(dto.client_id, ['internal.users:read', 'internal.users:write'])`
     returns `{ token, expiresIn }`.
- **Response:** `200` `ServiceTokenResponse` (`ServiceTokenResponseDto.from`) via `sendSuccess`:
  ```json
  { "access_token": "<jwt>", "token_type": "Bearer", "expires_in": 300,
    "scope": "internal.users:read internal.users:write" }
  ```
  `expires_in` is `expiresIn` (seconds, from `SERVICE_TOKEN_TTL`); `scope` is the space-delimited granted
  scopes.

  > **Contract-note (non-blocking, §9 note 1):** the `ServiceTokenResponse` schema is NOT wrapped in the
  > `{ success, data }` envelope in the contract (it lists `access_token`/`token_type`/`expires_in`/`scope`
  > at the top level, OAuth2-style). This spec follows the contract: the exchange returns the raw
  > OAuth2-shaped body (the one documented exception to the success envelope), matching how a standard
  > client-credentials endpoint is consumed. See §9 note 1.
- **Status / errors:** `200` ok · `400 ValidationError` (missing/invalid `grant_type`, missing
  `client_id`/`client_secret`) · `401 InvalidServiceCredentials` (bad client id/secret; generic) ·
  `429 RateLimited`.
- **Header:** none required (no `Idempotency-Key`).

### 3.2 `GET /internal/users?ids=` — batch-hydrate users (service token only)
- **Auth:** `requireServiceToken` → `requireScope('internal.users:read')`. A user token → `401
  ServiceUnauthorized`; a valid service token lacking `internal.users:read` → `403 ServiceForbidden`.
- **Middleware:** `requireServiceToken`, `requireScope('internal.users:read')` (a read; no idempotency).
- **Query params:** validated by `validateBody(GetUsersByIdsQueryDto, req.query)`:
  | Param | class-validator | Notes |
  |---|---|---|
  | `ids` | `@Matches(/^[0-9]+(,[0-9]+){0,99}$/)` (required) | Comma-separated internal ids, **1..100** (the regex's `{0,99}` repetitions cap the count at 100, mirroring the contract exactly). Any non-numeric / empty / >100 value → `400 ValidationError`. |
- **Behaviour:** `InternalUsersService.hydrate(ids)`:
  1. Split `ids` on `,`, `Number(...)` each, de-duplicate → `number[]` (≤100).
  2. **One** `userRepository.findByIds(ids)` — `SELECT <USERS_COLUMNS> … WHERE id IN (?) AND deleted_at IS
     NULL` (live rows only, no `SELECT *`, no N+1).
  3. Missing / soft-deleted ids are simply **absent** from the result (degrade-tolerant for the caller —
     Case 2; Identity just answers fast, the caller decides how to degrade).
- **Response:** `200` `UserListResponse` — `{ success:true, data: User[] }` via `sendSuccess`, each item
  `UserResponseDto.from(entity)` (never `password_hash`). **No pagination** — the set is bounded ≤100 by
  the contract, so no `meta` is emitted (contract's `meta` is optional).
- **Status / errors:** `200` ok · `400 ValidationError` (bad/missing/oversized `ids`) ·
  `401 ServiceUnauthorized` (missing/invalid service token OR a user token) · `403 ServiceForbidden`
  (valid token without `internal.users:read`).
- **Header:** `Authorization: Bearer <service-token>`.

### 3.3 `PATCH /internal/users/:id/status` — set a user's status (service token only)
- **Auth:** `requireServiceToken` → `requireScope('internal.users:write')`. User token → `401
  ServiceUnauthorized`; valid token without `internal.users:write` → `403 ServiceForbidden`.
- **Middleware:** `requireServiceToken` → `requireScope('internal.users:write')` →
  `idempotency({strict:true})`. The body carries no secret, so replaying the cached response is safe (§10;
  supports Care's retry+backoff on Cases 1 & 3 — integration.md NFR).
- **Request body:** `StatusUpdateRequest` (`validateBody(StatusUpdateRequestDto, req.body)`) — reuses
  module 5's DTO:
  | Field | class-validator | Notes |
  |---|---|---|
  | `status` | `@IsEnum(Status)` (required) | target ∈ `pending \| active \| suspended \| rejected`. Cases: `active`/`rejected` (Case 1), `suspended` (Case 3). |
  | `reason` | `@IsOptional() @IsString() @MaxLength(500)` | optional audit note (rejection/suspension reason) recorded on the `user_status_events` row. |
- **Behaviour:** `InternalUsersController.updateStatus` reads the target id **only** from the path `:id`
  (any `X-User-Id` header is ignored, §14) and calls
  `InternalUsersService.setStatus(targetId, body.status, body.reason ?? null)`, which delegates to
  `userStatusService.changeStatus(targetId, status, reason, 'care-service', 'internal')` (module 5, §4.1).
  `actor='care-service'` and `source='internal'` are **hard-coded server-side**, never from the request.
  Case 3 (`suspended`) revokes all sessions in the same transaction (must not degrade); Case 1
  (`active`/`rejected`) flips status without touching sessions.
- **Response:** `200` `UserResponse` — `{ success:true, data: User }` (`UserResponseDto.from` of the
  post-transition row) via `sendSuccess`.
- **Status / errors:** `200` ok · `400 IdempotencyKeyRequired` (missing `Idempotency-Key`) ·
  `400 ValidationError` (bad/missing `status`, over-long `reason`) · `400 InvalidStatusTransition` (target
  already in the requested status — no-op; surfaced from module 5) · `401 ServiceUnauthorized` (missing/
  invalid service token OR a user token) · `403 ServiceForbidden` (valid token without
  `internal.users:write`) · `404 UserNotFound` (`:id` is not a live user / is soft-deleted; from module 5).
- **Header:** `Authorization: Bearer <service-token>`, `Idempotency-Key` **required**.

---

## 4. Business rules (unit-test each — §12/§13 + `cross-service-integration`)

### 4.1 Constant-time credential compare (`ServiceTokenService.exchange`)
```
exchange(dto: ServiceTokenRequestDto): { token, expiresIn, scope }
```
1. **Compare both credentials in constant time.** For each of (`client_id` vs `env.serviceAuth.clientId`)
   and (`client_secret` vs `env.serviceAuth.clientSecret`): if the two byte lengths differ, the compare is
   `false` (a length mismatch cannot go through `timingSafeEqual`, which throws on unequal-length buffers);
   otherwise `crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))`. A private helper
   `timingSafeEqualStr(a, b): boolean` encapsulates the length guard. Both must be `true`.
2. If either compare is `false` → throw `InvalidServiceCredentialsError` (`401`, generic wording — does
   not reveal whether the id or the secret was wrong).
3. On success → `issueServiceToken(dto.client_id, ['internal.users:read', 'internal.users:write'])`; the
   issued token carries `type:'service'`, `sub=client_id`, `scope=[…]`, `exp=now+TTL`. Return
   `{ token, expiresIn, scope: 'internal.users:read internal.users:write' }`.

The secret and the issued token are **never logged** (§8/§14). No token is persisted (stateless RS256).

### 4.2 `requireScope(scope)` middleware (new — closes the enforcement gap)
Location: `src/lib/service-auth/require-scope.ts` (app-aware glue, sits beside `verify-service-token.ts`).
```
requireScope(scope: string): (req, res, next) => void
```
1. If `req.service` is undefined (guard mis-ordered — `requireServiceToken` did not run) → `next(
   ServiceUnauthorizedError)` (defensive; never fail open).
2. If `req.service.scope` does **not** include `scope` → `next(ServiceForbiddenError)` (`403`).
3. Else `next()`. It reads scope **only** from the verified token (`req.service.scope`, set by
   `requireServiceToken`), never from client input.

### 4.3 Batch hydrate — one query, no N+1, degrade-tolerant
`InternalUsersService.hydrate(ids)` runs exactly **one** `userRepository.findByIds(ids)` (`whereIn`,
live-only, explicit `USERS_COLUMNS`), regardless of the number of ids. Missing/soft-deleted ids are absent
from the response (no `404` for a partially-missing batch). Order is not guaranteed; the caller keys by
`id`. Bounded ≤100 by the query regex, so no pagination.

### 4.4 Status change delegates to the shared seam; never trusts `X-User-Id`
The target is `req.params.id` **only**. `InternalUsersService.setStatus` passes fixed
`actor='care-service'`, `source='internal'` into `userStatusService.changeStatus`; it does not read
`actor`/`source`/`userId` from the body or any header. All transition correctness (no-op `400`, missing
`404`, one audit row, suspend → revoke-all in one trx) is module 5's responsibility and is **not**
re-implemented here — this module's tests assert only that the delegation happens with the right arguments.

### 4.5 Rules to unit-test
1. **User token rejected everywhere on `/internal/*`.** A valid **user** JWT presented as
   `Authorization: Bearer <user-token>` to `GET /internal/users` or `PATCH /internal/users/:id/status` →
   `401 ServiceUnauthorized` (`verifyServiceToken` rejects the missing `type:'service'` marker); the
   service is never entered.
2. **Missing/invalid service token → 401.** No `Authorization` header, wrong scheme, or a malformed/expired
   token → `401 ServiceUnauthorized`.
3. **Valid token, wrong scope → 403.** A service token granting only `internal.users:read` hitting
   `PATCH …/status` (needs `internal.users:write`) → `403 ServiceForbidden`; and vice-versa a
   write-only-scope token hitting `GET /internal/users` → `403`. `requireScope` runs after
   `requireServiceToken`.
4. **Token carries both scopes.** A successful `exchange` issues a token whose decoded `scope` is exactly
   `['internal.users:read','internal.users:write']`, `type:'service'`, `sub=client_id`, and `expires_in`
   equals the configured TTL in seconds.
5. **Invalid client creds → generic 401.** `exchange` with a wrong `client_id` OR wrong `client_secret`
   (or both) → `InvalidServiceCredentialsError` (`401`); no token minted; the response wording is identical
   regardless of which field was wrong (no enumeration).
6. **Constant-time compare, length-guarded.** A `client_secret` of a different length than the configured
   one does not throw (from `timingSafeEqual`'s unequal-length error) — the helper returns `false` and the
   exchange yields a clean `401`.
7. **Bad `ids` → 400.** `GET /internal/users?ids=` with a non-numeric (`1,a,3`), empty, trailing-comma, or
   **>100** value → `400 ValidationError` (mirrors the contract regex); the service/repo is never called.
8. **Batch is a single query (no N+1).** `hydrate([1,2,3,…])` invokes `userRepository.findByIds` **once**
   with the full id array (asserted via a mock call-count of 1), never once per id.
9. **Missing ids absent, degrade-tolerant.** `hydrate([1, 999999])` where `999999` does not exist returns
   only the live users found; no error, no `404`.
10. **`X-User-Id` ignored.** `PATCH /internal/users/42/status` with header `X-User-Id: 7` calls
    `changeStatus(42, …)` (the path id), never `7`.
11. **Delegates with fixed actor/source.** `setStatus(42, 'suspended', reason)` calls
    `userStatusService.changeStatus(42, 'suspended', reason, 'care-service', 'internal')` — `actor`/`source`
    are the fixed internal constants, not client-derived.
12. **Internal suspend revokes all sessions atomically.** `PATCH …/status → suspended` results in
    `changeStatus` revoking every refresh token in the same transaction as the flip (Integration Case 3,
    must not degrade). This behavior is **owned + unit-tested by module 5**; module 6's integration test
    asserts the end-to-end effect (status `suspended` + sessions gone) over the real wiring.
13. **Secret never logged.** No log line emitted by the exchange contains `client_secret` or the issued
    token (§8).

e2e (integration, real wiring — §12): obtain a token via `POST /internal/auth/token`, then
`GET /internal/users?ids=` returns the seeded users; a user cookie/token is rejected `401`; a
scope-mismatched token is `403`; `PATCH …/status → suspended` flips status and kills the seeded session in
one shot. Mock only system-external callers; never mock repos/services/DB/Redis.

---

## 5. Module skeleton (files to create / modify — §5/§17 order)

**Create — new middleware (`lib/service-auth/`):**
```
src/lib/service-auth/require-scope.ts        # requireScope(scope): after requireServiceToken; ServiceForbiddenError on missing scope (§4.2)
```

**Create — module `app/internal/`:**
```
src/app/internal/
  enums.ts                                     # InternalScope enum: USERS_READ='internal.users:read', USERS_WRITE='internal.users:write'; SERVICE_SCOPES = [read, write]
  dto/service-token-request.dto.ts             # ServiceTokenRequestDto: @Equals('client_credentials') grant_type; @IsString @IsNotEmpty client_id, client_secret
  dto/service-token-response.dto.ts            # ServiceTokenResponseDto: access_token, token_type='Bearer', expires_in, scope; static from({token,expiresIn,scope})
  dto/get-users-by-ids-query.dto.ts            # GetUsersByIdsQueryDto: @Matches(/^[0-9]+(,[0-9]+){0,99}$/) ids  (mirrors contract regex, caps at 100)
  service/service-token.service.ts             # @injectable() ServiceTokenService.exchange(dto) — constant-time creds + issueServiceToken (§4.1)
  service/internal-users.service.ts            # @injectable() InternalUsersService.hydrate(ids) [findByIds] + setStatus(id,status,reason) [→ UserStatusService] (§4.3/§4.4)
  controller/internal-auth.controller.ts       # @injectable(); issueToken: validate → exchange → ServiceTokenResponseDto → sendSuccess; catch(err){next(err)}
  controller/internal-users.controller.ts      # @injectable(); getByIds / updateStatus; validate → service → UserResponseDto → sendSuccess; ignores X-User-Id
  routes.ts                                     # POST /auth/token (rateLimit), GET /users (requireServiceToken+requireScope read), PATCH /users/:id/status (…write + idempotency)
  errors.ts                                     # InvalidServiceCredentialsError (reuse ServiceUnauthorized/ServiceForbidden from lib/auth/errors)
  types.ts                                      # ServiceTokenResult, ExchangeArgs, etc. (§6 — no inline types)
tests/unit/internal/service-token.service.test.ts   # rules 4,5,6,13
tests/unit/internal/internal-users.service.test.ts  # rules 8,9,10,11
tests/unit/internal/require-scope.test.ts           # rule 3 (+ defensive no-req.service)
tests/integration/internal.test.ts                  # rules 1,2,3,7,12 e2e over real wiring (token exchange → hydrate → suspend)
```

**Modify:**
```
src/app/auth/repository/user.repository.ts   # + findByIds(ids: number[], conn?) — SELECT USERS_COLUMNS WHERE id IN (?) AND deleted_at IS NULL (whereIn; one query; no SELECT *)
src/lib/di/tokens.ts                           # + ServiceTokenService, InternalUsersService, InternalAuthController, InternalUsersController
src/lib/di/container.ts                         # register the four above (internal module block; InternalUsersService depends on UserStatusService + userRepository.findByIds)
src/routes.ts                                   # routes.use("/internal", internalRoutes)
docs/INDEX.md                                   # add the internal module row (mark implemented/spec)
docs/service-card.md                            # flag: /internal/* endpoints (token exchange + batch hydrate + status) now specced — hub re-syncs (do not hand-copy)
```

### 5.1 Repository surface (added to `app/auth/repository/user.repository.ts`)
Exported function, `conn: Knex = db`; explicit `USERS_COLUMNS`; never `SELECT *`.

| Function | SQL shape | Index used |
|---|---|---|
| `findByIds(ids, conn?): Promise<UserEntity[]>` | `SELECT <USERS_COLUMNS> FROM users WHERE id IN (?) AND deleted_at IS NULL` (via `.whereIn("id", ids)`) | `users` PK (`id`) — one index-backed batch read, no N+1 (§16). |

Returns live users only; the caller (`hydrate`) treats absent ids as simply not found. An empty `ids`
array is guarded upstream by the query DTO (`@Matches` requires ≥1), so `findByIds` is never called with
`[]`.

### 5.2 Service surface
| Method | Kind | Notes |
|---|---|---|
| `ServiceTokenService.exchange(dto): { token; expiresIn; scope }` | endpoint | §4.1; constant-time creds → `issueServiceToken`. Throws `InvalidServiceCredentialsError`. |
| `InternalUsersService.hydrate(ids: number[]): Promise<UserEntity[]>` | endpoint | §4.3; one `findByIds`; no authz (route enforces scope). |
| `InternalUsersService.setStatus(targetId, toStatus, reason): Promise<UserEntity>` | endpoint | §4.4; delegates to `userStatusService.changeStatus(targetId, toStatus, reason, 'care-service', 'internal')`. |

### 5.3 Routes (`app/internal/routes.ts`)
One `internalRoutes` Router mounted at `/internal` in `src/routes.ts`; controllers resolved lazily from DI
(`container.resolve(TOKENS.InternalAuthController)` / `TOKENS.InternalUsersController`), matching the
auth/sessions router pattern.
```
internalRoutes.post("/auth/token",
    rateLimit("service-token", {windowMs: toMs("1m"), max: 30, keyBy: byIp}),
    issueToken)                                                        // NO requireServiceToken — it IS the exchange
internalRoutes.get("/users",
    requireServiceToken, requireScope(InternalScope.USERS_READ), getByIds)
internalRoutes.patch("/users/:id/status",
    requireServiceToken, requireScope(InternalScope.USERS_WRITE), idempotency({strict:true}), updateStatus)
```
`byIp` is the shared IP key deriver (`req.ip ?? "unknown"`, as in `app/auth/routes.ts`).

---

## 6. Error codes

Stable `AppError` instances (name = `code` in the envelope, §15). Service-auth-infra errors are reused
from `src/lib/auth/errors.ts`; the one module-specific error lives in `src/app/internal/errors.ts`.

| ErrorName (`code`) | HTTP | Source | When |
|---|---|---|---|
| `ValidationError` | 400 | `lib/validation` | `ServiceTokenRequest`, `GetUsersByIdsQuery` (bad `ids`), or `StatusUpdateRequest` fails validation. |
| `InvalidStatusTransition` | 400 | `app/users/errors.ts` (module 5) | `PATCH …/status` target already in the requested status (surfaced through `changeStatus`). |
| `IdempotencyKeyRequired` | 400 | `lib/idempotency` | `Idempotency-Key` header missing on `PATCH /internal/users/:id/status`. |
| `ServiceUnauthorized` | 401 | `lib/auth/errors.ts` | Missing/invalid service token, OR a user token presented to any `/internal/*` guarded route. |
| `InvalidServiceCredentials` | 401 | `app/internal/errors.ts` | Wrong `client_id`/`client_secret` on the exchange (generic; no field enumeration). |
| `ServiceForbidden` | 403 | `lib/auth/errors.ts` | Valid service token lacking the route's required scope (`internal.users:read`/`:write`). |
| `UserNotFound` | 404 | `app/users/errors.ts` (module 5) | `PATCH …/status` `:id` is not a live user (absent/soft-deleted), via `changeStatus`. |
| `RateLimited` | 429 | `lib/http/rate-limit.ts` | The token exchange exceeds its window. |

Declaration (wording stable):
```ts
export const InvalidServiceCredentialsError = new AppError("Invalid client credentials", 401, "InvalidServiceCredentials");
```
Reused: `ServiceUnauthorizedError` (401, `ServiceUnauthorized`), `ServiceForbiddenError` (403,
`ServiceForbidden`) from `lib/auth/errors.ts`; `ValidationError`/`IdempotencyKeyRequired`/`RateLimited`
from the shared middleware; `InvalidStatusTransition`/`UserNotFound` from module 5's `app/users/errors.ts`.

---

## 7. Security

- **Service tokens only; user tokens rejected (§14, `cross-service-integration`).** Every `/internal/*`
  route except the exchange is behind `requireServiceToken`, which verifies the RS256 signature (with
  `SERVICE_JWT_PUBLIC_KEY`) and the `type:'service'` marker — a user JWT is rejected `401`. A stolen user
  cookie can never reach the internal surface.
- **Scope enforced deny-by-default.** `requireScope` gates read vs write; a token is scoped to exactly
  what it needs. Reads scope only from the verified token (`req.service.scope`), never from client input.
- **Never trust `X-User-Id` / `body.userId`.** The status target is the path `:id`; `actor='care-service'`
  and `source='internal'` are fixed server-side. No caller-supplied identity is an authorization input.
- **No static forever-key (ADR 0005).** The exchange mints short-lived (`SERVICE_TOKEN_TTL`, default 300s)
  scoped RS256 tokens; there is no long-lived shared key. Signed with a **separate** service key from the
  user access key, so a leaked user key cannot mint a service token (and vice-versa).
- **Constant-time credential compare.** `client_id`/`client_secret` compared with `crypto.timingSafeEqual`
  (length-guarded); invalid credentials return a **generic** `401` (no field enumeration, no timing leak).
- **Rate limiting (§14).** The token exchange (an S2S credential-abuse surface) is rate-limited by IP;
  fails open on a Redis outage (a rate limiter must never take the request path down, §11).
- **Idempotency on the state change (§10).** `PATCH …/status` requires an `Idempotency-Key`; its body
  carries no secret, so replaying the cached response is safe — this is what makes Care's retry+backoff on
  Cases 1 & 3 correct. The token exchange is deliberately **exempt** (secret-minting, ADR 0008).
- **No secret leakage (§8).** `client_secret`, service tokens, and password hashes are never logged;
  responses use `UserResponseDto` (no `password_hash`). `env.serviceAuth.*` is zod-validated with **no
  defaults on secrets**. `helmet` + CORS applied app-wide at bootstrap.
- **Network isolation (infra).** The `/internal` surface is served by the internal-scheme ALB, unreachable
  from the public internet ([operations.md](../architecture/operations.md)) — an operations concern
  referenced here, not implemented in the request path.
- **Password hashing** (argon2id; bcrypt ≥12 rounds only as a documented fallback) is owned by `auth`;
  this module never touches user credentials.

---

## 8. Out of scope (this module)

- **The status-transition logic + audit** — the flip, `revokeAllForUser`, and the `user_status_events`
  write live in module 5's `UserStatusService.changeStatus`; module 6 only **calls** it with
  `source='internal'`, `actor='care-service'`. This module owns the transport, the service-token guard,
  `requireScope`, `X-User-Id` rejection, and the batch-hydrate query — **not** the transition semantics.
- **The `users` table and its migrations** — owned by module 1 (`auth`); this module only adds a read
  (`findByIds`) and reuses `UserResponseDto`.
- **Session/refresh-token lifecycle** — rotation, reuse detection, `revokeAllForUser` (sessions, module
  2). Case 3's revoke-all is delegated, not implemented here.
- **The caller side (Care)** — token caching/refresh, the 2s timeout + retry/backoff, and the per-case
  degrade-vs-must-not-degrade decision live in **Care** (its
  [integration-and-resilience.md](../../../vcare-care-api/docs/architecture/integration-and-resilience.md))
  and the hub. Identity just answers; it does not encode the caller's failure policy.
- **Network isolation / ALB wiring** — infra ([operations.md](../architecture/operations.md)); this spec
  assumes it, does not build it.
- **Issuing user JWTs, `/auth/*`, admin `/users/*` transport** — modules 1–5.
- **Clinical/marketplace domain, payments, notifications, the video provider, SMS/WhatsApp, the Phase-2 AI
  service** — Care and the platform (§18).

Platform-altitude concerns (the three integration cases + their opposite failure policies, cross-service
data ownership, NFR/SLO, capacity, deployment topology) live in the hub and this service's
[integration](../architecture/integration.md) shard — referenced, never restated.

---

## 9. Open questions / contract notes

No **blocking** open questions — every decision was pre-resolved in [brainstorm.md](./brainstorm.md), ADR
0005, and the `cross-service-integration` skill. Two non-blocking contract observations are recorded for
traceability (the contract remains source of truth; neither needs a human decision):

1. **`ServiceTokenResponse` is un-enveloped (OAuth2-shaped), by design.** Every other success response in
   the contract uses `{ success:true, data, … }`, but `ServiceTokenResponse` lists
   `access_token`/`token_type`/`expires_in`/`scope` at the top level — the standard client-credentials
   grant shape a token client expects. This spec follows the contract: `POST /internal/auth/token` returns
   the raw OAuth2 body (the one documented exception to the success envelope), so Care can consume it with
   an off-the-shelf client-credentials flow. Resolved autonomously; no contract change, no human decision.
2. **`GET /internal/users` returns no `meta` (bounded, un-paginated).** The contract's `UserListResponse`
   makes `meta` (`PageMeta`) optional; §9's cursor-pagination rule is for **unbounded** lists, whereas this
   set is hard-capped at ≤100 by the `ids` regex. Omitting `meta` here is within the contract and correct
   (there is no "next page" of an explicit id list). Resolved autonomously; non-blocking.

---

## 10. As-built notes

Implemented as specced (module 6 of 6, `/develop` 2026-07-28). No deviations from the contract or spec.

**Created**
- `src/lib/service-auth/require-scope.ts` — `requireScope(scope)`; deny-by-default. Defensive `401`
  (`ServiceUnauthorizedError`) when `req.service` is undefined (never fail open); `403`
  (`ServiceForbiddenError`) when the granted `req.service.scope` lacks the required scope.
- `src/app/internal/` — `enums.ts` (`InternalScope`, `SERVICE_SCOPES`), `types.ts` (`ServiceTokenResult`),
  `errors.ts` (`InvalidServiceCredentialsError`), `dto/{service-token-request,service-token-response,
  get-users-by-ids-query}.dto.ts`, `service/{service-token,internal-users}.service.ts`,
  `controller/{internal-auth,internal-users}.controller.ts`, `routes.ts`.
- Tests: `tests/unit/internal/{service-token.service,internal-users.service,require-scope}.test.ts`,
  `tests/integration/internal.test.ts`.

**Modified**
- `src/app/auth/repository/user.repository.ts` — added `findByIds(ids, conn?)` (single `whereIn`,
  `deleted_at IS NULL`, explicit `USERS_COLUMNS`, no `SELECT *`, no N+1).
- `src/lib/di/tokens.ts` + `src/lib/di/container.ts` — registered `ServiceTokenService`,
  `InternalUsersService`, `InternalAuthController`, `InternalUsersController`.
- `src/routes.ts` — `routes.use("/internal", internalRoutes)`.

**Decisions honored**
- `POST /internal/auth/token` returns the **un-enveloped** OAuth2 body (`res.status(200).json(dto)`, NOT
  `sendSuccess`) per the contract + §9 note 1. Credential compare is constant-time via
  `crypto.timingSafeEqual` with a length guard (`timingSafeEqualStr`), evaluating both id and secret before
  deciding, and throwing a generic `401` (no field enumeration).
- `X-User-Id` is never read — the status target is `req.params.id` only; `actor='care-service'` /
  `source='internal'` are hard-coded server-side and passed to module 5's `UserStatusService.changeStatus`.

**Outcome**
- `npm run typecheck` — clean (integration test typechecked separately with the project config + jest/node
  types; clean).
- `npm test` (unit) — **18 suites / 200 tests GREEN**, including the 3 new internal suites; no prior-suite
  regression.
- `tests/integration/internal.test.ts` — written; not executed here (requires live Postgres + Redis:
  `docker compose up -d postgres redis && npm run migrate && npm run test:integration`).
</content>
</invoke>
