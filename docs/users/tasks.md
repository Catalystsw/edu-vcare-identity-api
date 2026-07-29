---
title: "Users — Tasks"
owner: identity-team
service: identity-service
module: users
status: in-progress
last_verified: 2026-07-29
tags: [users, tasks, module, user-story-2]
related: [spec, data-model, rbac-ownership-guard]
---

# users — Tasks

_Source: docs/users/spec.md • Updated: 2026-07-29_

## Legend
- [ ] todo  ·  [~] in-progress  ·  [x] done

## Tasks (build order §17)
- [x] (migration) `20260728120005_create_user_status_events` — table + CHECKs + fk_user_status_events_user_id + idx (user_id, created_at)
- [x] (entity) UserStatusEventEntity
- [x] (types) StatusEventSource, NewStatusEventRow, UserStatusEventRow
- [x] (request-dto) StatusUpdateRequestDto (@IsEnum status; @IsOptional @IsString @MaxLength(500) reason)
- [x] (response-dto) reuse UserResponseDto (auth)
- [x] (repository) user.repository: + listUsers (composite (created_at,id) keyset) + updateStatus
- [x] (repository) user-status-event.repository: insertStatusEvent + STATUS_EVENT_COLUMNS + toEntity
- [x] (lib) keyset-cursor helper (encode/decode composite (created_at,id) cursor)
- [x] (errors) UserNotFoundError (404), InvalidStatusTransitionError (400)
- [x] (service) UserStatusService.changeStatus — shared seam; register in container.ts
- [x] (service) UsersService.listUsers + getById; register in container.ts
- [x] (controller) UsersController + register in container.ts
- [x] (routes) app/users/routes.ts (GET /users admin; GET /users/:id owner-or-admin; PATCH /users/:id/status admin+idempotency)
- [x] (mount) mount usersRoutes in src/routes.ts
- [x] (di) tokens + container registration
- [x] (tests-unit) user-status.service.test.ts (rules 4,5,6,7,9) + users.service.test.ts (rules 2,8,10)
- [~] (tests-integration) tests/integration/users.test.ts — written; requires live PG+Redis to execute
- [ ] (manual-qa) CURL smoke  ← handed to /manual-qa

## Rule → test map (§13/§4.5)
- Admin-only list/status (non-admin → 403) — restrictTo guard, verified in integration.
- Owner-or-admin get; 403 before existence disclosure; 404 for owner/admin on absent/soft-deleted — users.service unit.
- Suspension revokes ALL sessions in same trx + one audit row (correct actor/source) — user-status.service unit.
- Same-status → 400 no write; soft-deleted/absent → 404 no trx — user-status.service unit.
- Cursor hasMore/nextCursor, no overlap on equal created_at (id tiebreak) — users.service unit.
- actor/source server-resolved (body cannot forge) — user-status.service unit + integration.
- Response strips hash — users.service unit (UserResponseDto).
- Idempotent `PATCH /users/:id/status`: same key replays the cached 200 with no second audit row; the
  cache is namespaced per principal so a second admin reusing the key on the SAME target (caller as the only
  variable) executes its own request rather than being served the first admin's body — integration.
</content>
</invoke>
