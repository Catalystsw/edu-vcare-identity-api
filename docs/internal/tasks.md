---
title: "Internal (Service-to-Service) — Tasks"
owner: identity-team
service: identity-service
module: internal
status: in-progress
last_verified: 2026-07-28
tags: [internal, tasks, module, user-story-2, service-token, s2s]
related: [spec, integration, cross-service-integration]
---

# internal — Tasks

_Source: docs/internal/spec.md • Updated: 2026-07-28_

## Legend
- [ ] todo  ·  [~] in-progress  ·  [x] done

## Tasks (build order §17)
- [x] (repository) userRepository.findByIds — whereIn, live-only, USERS_COLUMNS, one query (no N+1)
- [x] (middleware) lib/service-auth/require-scope.ts — requireScope(scope) after requireServiceToken
- [x] (enums) InternalScope + SERVICE_SCOPES
- [x] (errors) InvalidServiceCredentialsError (reuse ServiceUnauthorized/ServiceForbidden)
- [x] (types) ServiceTokenResult
- [x] (request-dto) ServiceTokenRequestDto, GetUsersByIdsQueryDto (reuse StatusUpdateRequestDto)
- [x] (response-dto) ServiceTokenResponseDto (un-enveloped OAuth2 shape; reuse UserResponseDto)
- [x] (service) ServiceTokenService.exchange — constant-time creds + issueServiceToken
- [x] (service) InternalUsersService.hydrate + setStatus (delegates to UserStatusService)
- [x] (controller) InternalAuthController (issueToken) + InternalUsersController (getByIds/updateStatus)
- [x] (routes) app/internal/routes.ts — token exchange (rateLimit), users (requireServiceToken+requireScope), status (+idempotency)
- [x] (di) register the four in tokens.ts + container.ts
- [x] (mount) routes.use("/internal", internalRoutes) in src/routes.ts
- [x] (tests) unit — service-token / internal-users / require-scope
- [~] (tests) integration — tests/integration/internal.test.ts (written; requires live PG+Redis)
</content>
