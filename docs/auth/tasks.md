---
title: "Auth — Tasks"
owner: identity-team
service: identity-service
module: auth
status: in-progress
diataxis: how-to
last_verified: 2026-07-28
tags: [auth, tasks, module, user-story-1]
related: [spec, brainstorm]
---

# auth — Tasks

_Source: docs/auth/spec.md • Updated: 2026-07-28_

## Legend
- [ ] todo  ·  [~] in-progress  ·  [x] done

## Tasks (CLAUDE.md §17 build order)
- [x] (migration) create_users — table + partial-unique email + indexes + soft-delete + comments
- [x] (migration) create_refresh_tokens — table + named FK + covering indexes + comments
- [x] (migration) create_email_verifications — table + named FK + covering indexes + comments
- [x] (entity) UserEntity
- [x] (enums) Role, Status, RegisterableRole
- [x] (request-dto) RegisterRequestDto, LoginRequestDto, UpdateMeRequestDto
- [x] (response-dto) UserResponseDto.from() — never exposes password_hash
- [x] (repository) user.repository — USERS_COLUMNS + toEntity + insert/findByEmail/findById/updateById
- [x] (errors) InvalidCredentials / EmailInUse / UserNotFound
- [x] (types) IssuedToken, IssuedSession, JwtClaims, UpdateUserPatch + row types
- [x] (seam) pkg/crypto/token.ts (generateToken/hashToken)
- [x] (seam) email-verification: repository + service.issue(userId, conn?)
- [x] (seam) sessions: refresh-token repository + session service.issue/revokeCurrent + cookies.ts
- [x] (lib) http/rate-limit.ts — Redis-backed, fail-open
- [x] (lib) auth/access-token.ts — RS256 access-token minting
- [x] (lib) knex/errors.ts — isUniqueViolation
- [x] (service) AuthService + register in container.ts
- [x] (controller) AuthController + register in container.ts
- [x] (routes) auth routes.ts (rateLimit/idempotency/authenticate wiring)
- [x] (mount) mount authRoutes under /auth in src/routes.ts
- [x] (di) tokens.ts — AuthService/AuthController/SessionService/EmailVerificationService
- [x] (typecheck) npm run typecheck clean
- [x] (as-built) fill spec §10 As-built notes
- [x] (tests) unit — auth.service / auth.validation / auth.controller (rules 1–13) + new lib/idempotency & lib/rate-limit suites; 69 total green
- [~] (tests) integration — tests/integration/auth.test.ts written & typecheck-clean; pending infra to execute (`docker compose up -d postgres redis && npm run migrate && npm run test:integration`)
- [x] (fix-review) review-20260728-0352 — resolved original 1 Medium + 4 Low, then the re-review's NEW Medium (interim Set-Cookie caching stored the raw refresh token in Redis): idempotency now caches only {statusCode, body} and `POST /auth/login` is exempt from idempotency (mints a fresh session; rate-limit guards abuse; recorded as ADR 0008). Verifying re-review PASSED — review file deleted (absence = clean); 69/69 unit green
- [~] (manual-qa) CURL smoke — script authored in docs/auth/manual-qa.md; BLOCKED pending infra (no Docker/Postgres/Redis in this env), integration suite stands in
</content>
