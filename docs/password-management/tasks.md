---
title: "Password Management — Tasks"
owner: identity-team
service: identity-service
module: password-management
status: in-progress
last_verified: 2026-07-28
tags: [password-management, tasks, module, user-story-2]
related: [spec, security, sessions-tokens]
---

# password-management — Tasks

_Source: docs/password-management/spec.md • Updated: 2026-07-28_

## Legend
- [ ] todo  ·  [~] in-progress  ·  [x] done

## Tasks (build order §17)
- [x] (migration) 20260728120004_create_password_resets.ts — table + FK + 2 indexes + comments
- [x] (seam) PasswordService.hash/verify extracted from AuthService (auth delegates)
- [x] (seam) UserWriterService.setPasswordHash + userRepository.setPasswordHash
- [x] (seam) SessionService.revokeAllExcept + refreshTokenRepository.revokeAllExcept
- [x] (entity) PasswordResetEntity
- [x] (request-dto) ForgotPasswordRequestDto, ResetPasswordRequestDto, ChangePasswordRequestDto
- [x] (repository) password_resets: insert / findByTokenHash / markUsed / deleteOutstandingForUser
- [x] (service) PasswordManagementService (forgot / reset / change) + register in container.ts
- [x] (controller) PasswordManagementController + register in container.ts
- [x] (notification) sendPasswordResetEmail fire-and-forget hook
- [x] (errors) TokenExpiredOrUsedError (410)
- [x] (types) PasswordResetRow / NewPasswordResetRow
- [x] (routes) password-management routes.ts (/auth)
- [x] (mount) mount in src/routes.ts
- [x] (di) tokens.ts + container.ts
- [x] (tests-unit) service business rules 1–13 + DTO validation  ← §12
- [~] (tests-integration) password-management.test.ts (written; needs live PG/Redis)
- [ ] (manual-qa) CURL smoke  ← handed to /manual-qa
</content>
</invoke>
