---
title: "Sessions — Tasks"
owner: identity-team
service: identity-service
module: sessions
status: in-progress
last_verified: 2026-07-28
tags: [sessions, tasks, module, user-story-1]
related: [spec, brainstorm]
---

# sessions — Tasks

_Source: docs/sessions/spec.md • Updated: 2026-07-28_

## Legend
- [ ] todo  ·  [~] in-progress  ·  [x] done

## Tasks (CLAUDE.md §17 build order)
- [x] (migration) refresh_tokens: add family_id column + idx_refresh_tokens_family_id + header comment; reconcile data-model.md
- [x] (entity) SessionEntity (+ isCurrent)
- [x] (response-dto) SessionResponseDto.from(entity)
- [x] (repository) REFRESH_TOKEN_COLUMNS + toEntity; findByHash, insert(+family_id), revokeById, revokeFamily, revokeAllForUser, listActiveForUser; keep revokeByTokenHash
- [x] (seam) UserReaderService.findActiveById in app/auth (breaks DI cycle)
- [x] (service) SessionService: issue sets family_id; + rotate, listActiveForUser, revokeAllForUser, listSessions, revokeSessions, assertOwnerOrAdmin; inject UserReaderService
- [x] (controller) SessionsController: refresh / listSessions / revokeSessions
- [x] (errors) app/sessions/errors.ts (NotFound)
- [x] (routes) app/sessions/routes.ts (POST /auth/refresh, GET|DELETE /users/:id/sessions)
- [x] (wiring) DI tokens + container registrations (UserReaderService, SessionsController)
- [x] (mount) mount sessionRoutes in src/routes.ts
- [x] (typecheck) npm run typecheck clean
- [x] (regression) npm test — auth unit suite stays GREEN (7 suites / 69 tests)
- [x] (tests-unit) session.service.test.ts (rules 1–11) + session-response.dto.test.ts (no token_hash/family_id on the wire) — 29 tests GREEN; full unit suite 9 suites / 98 tests; typecheck clean
- [~] (tests-integration) sessions.test.ts written + typecheck-clean; NOT executed here (Postgres + Redis down). Run with: `docker compose up -d postgres redis && npm run migrate && npm run test:integration`
- [ ] (manual-qa) CURL smoke  ← handed to /manual-qa (next phase)
