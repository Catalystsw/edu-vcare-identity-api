---
title: "Users — Brainstorm"
owner: identity-team
service: identity-service
module: users
status: draft
diataxis: explanation
last_verified: 2026-07-28
tags: [users, brainstorm, module, user-story-2]
related: [security, data-model, integration, rbac-ownership-guard]
---

# Users — Brainstorm

**User Story 2, module 5 of 6.** The admin/account-administration surface. Owns the `user_status_events`
audit table and the **status-transition service** that module 6 (`internal`) reuses. Reuses the `users`
table (auth), `SessionService.revokeAllForUser` (sessions), and cursor pagination.

> Note-and-move-on; contract + data-model + rbac-ownership-guard skill specify behavior. Decisions pre-resolved.

## Scope
| Endpoint | Job | Auth |
|---|---|---|
| `GET /users` | Cursor-paginated list of users. | authenticate + **admin only** |
| `GET /users/:id` | One user's public profile. | authenticate + **admin or owner** |
| `PATCH /users/:id/status` | Admin status transition; **suspension revokes ALL sessions**; writes an audit row. | authenticate + **admin only** |

Plus the **shared service** `UserStatusService.changeStatus(targetId, toStatus, reason, actor, source, conn)`
— the single all-or-nothing transition used by BOTH this module's admin PATCH (`source='public'`,
`actor=admin.public_id`) and module 6's `PATCH /internal/users/:id/status` (`source='internal'`,
`actor='care-service'`). This is the seam that keeps Integration Cases 1 & 3 correct in one place.

## Locked (contract / §13 / rbac-ownership-guard / ADR 0002 & 0004)
- **RBAC deny-by-default:** list + status change are **admin-only** (`restrictTo('admin')`); get-by-id is
  **admin-or-owner** (ownership resolved server-side: `caller.userId === :id` OR admin), never client input.
- **Suspension revokes ALL refresh tokens** in the SAME transaction as the status flip (ADR 0002; the
  security half of Integration Case 3 — must not half-apply).
- **Every transition writes one `user_status_events` row** inside the same trx (ADR 0004): from/to/reason/
  actor/source. Actor + source resolved **server-side**, never from client input.
- **Cursor pagination only** (§9): `cursor, limit(≤100,default 20), sortBy(created_at), sortOrder(desc)`;
  `sendPaginated` envelope. `:id` = internal id.
- **Idempotency** on the PATCH (§10; secret-free body → replay-safe). Response DTOs reuse `UserResponseDto`/
  `UserListResponse`.

## Decisions I'm baking
1. **New migration `create_user_status_events`** — columns/indexes per [data-model.md](../architecture/data-model.md):
   `id`, `user_id BIGINT NOT NULL` (FK→users CASCADE), `from_status`/`to_status` VARCHAR(20) CHECK, `reason
   VARCHAR(500)`, `actor VARCHAR(255) NOT NULL`, `source VARCHAR(20) CHECK (source IN ('public','internal'))`,
   `created_at`; `idx_user_status_events_user_id (user_id, created_at)`. `write-migration` skill.
2. **Transition rules:** target ∈ `pending|active|suspended|rejected`; changing to the **current** status is
   a `400` (nothing to change, no audit row); a status change on a soft-deleted user → `404`. Suspension
   (`→suspended`) revokes all sessions; other transitions do not touch sessions. Keep the matrix permissive
   otherwise (admin may reactivate a suspended/rejected account to `active`).
3. **`UserStatusService` lives in `app/users/`** and depends on `SessionService.revokeAllForUser` +
   `user.repository` (via the auth-owned reader/writer seams or a `users`-owned repo method — the dev picks
   the acyclic option; `users` is the natural owner of admin reads/writes of the `users` table alongside auth's
   self-service reads). Add `user.repository.updateStatus(id, toStatus, conn)` + `listUsers(cursor args, conn)`.
4. **`GET /users` cursor** keyed on `created_at` + `id` tiebreak (stable); admin-only.

## Non-goals
Self-service profile (`/auth/me`, done in auth), the `/internal/*` transport (module 6 — it CALLS
`UserStatusService`), password/session endpoints, email sending.

## Build order (§17)
`create_user_status_events` migration → repository (`listUsers`, `updateStatus`, `insertStatusEvent`) →
`UserStatusService.changeStatus` + `UsersService` (list/get) → DTOs (reuse) → controller → routes
(`/users`) with `restrictTo`/ownership → DI/routes → tests → CURL.
