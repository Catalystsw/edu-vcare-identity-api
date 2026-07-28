---
title: "Email Verification — Tasks"
owner: identity-team
service: identity-service
module: email-verification
status: in-progress
last_verified: 2026-07-28
tags: [email-verification, tasks, module, user-story-1]
related: [spec, brainstorm]
---

# email-verification — Tasks

_Source: docs/email-verification/spec.md • Updated: 2026-07-28_

## Legend
- [ ] todo  ·  [~] in-progress  ·  [x] done

## Tasks (build order §17)
- [x] (migration) email_verifications table — already shipped in the auth slice; no schema change
- [x] (entity) EmailVerificationEntity
- [x] (request-dto) VerifyEmailRequestDto, ResendVerificationRequestDto
- [x] (response-dto) reuse UserResponseDto (verify) + plain {message:"ok"} (resend)
- [x] (types) EmailVerificationRow row alias (§6)
- [x] (repository) EMAIL_VERIFICATIONS_COLUMNS + toEntity + findByTokenHash (FOR UPDATE) / markVerified / deleteOutstandingForUser; keep insert
- [x] (seam-read) UserReaderService.findLiveByEmail(email, conn?)
- [x] (seam-write) UserWriterService.markEmailVerified(userId, conn?) + user.repository.markEmailVerified
- [x] (notification) sendVerificationEmail fire-and-forget hook (stub, §18)
- [x] (service) EmailVerificationService.verify / resend + EMAIL_VERIFICATION_TTL const; keep issue
- [x] (controller) EmailVerificationController (verifyEmail / resendVerification) + register in container.ts
- [x] (routes) email-verification/routes.ts (idempotency(strict); resend adds rateLimit 5/hr IP+email)
- [x] (wiring) DI tokens (EmailVerificationController, UserWriterService) + container registrations
- [x] (mount) mount emailVerificationRoutes under /auth in src/routes.ts
- [x] (typecheck) npm run typecheck clean
- [x] (regression) npm test unit stays green (auth + sessions untouched behaviourally)
- [x] (tests-unit) unit suite for the service + DTOs — 27 tests green (rules 1-12); full suite 126 passing, no auth/sessions regression
- [~] (tests-integration) integration suite written + typecheck-clean; PENDING live infra to execute: `docker compose up -d postgres redis && npm run migrate && npm run test:integration`
- [ ] (manual-qa) CURL smoke  ← handed to /manual-qa
