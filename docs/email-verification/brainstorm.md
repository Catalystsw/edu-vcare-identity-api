---
title: "Email Verification — Brainstorm"
owner: identity-team
service: identity-service
module: email-verification
status: draft
diataxis: explanation
last_verified: 2026-07-28
tags: [email-verification, brainstorm, module, user-story-1]
related: [security, data-model, api]
---

# Email Verification — Brainstorm

**User Story 1, module 3 of 4.** Owns the `email_verifications` table and the verify/resend surface.
The `EmailVerificationService.issue(userId, conn?)` primitive already exists (built as an `auth` seam and
called transactionally by register); this module adds **consumption** (`verify-email`) and **re-issue**
(`resend-verification`), plus the notification hand-off (sending the email itself is async/out-of-scope, §18).

> Note-and-move-on brainstorm — the contract fully specifies these. Decisions pre-resolved for the
> autonomous run.

## Scope
| Endpoint | Job | Auth |
|---|---|---|
| `POST /auth/verify-email` | Consume a single-use token → set `email_verifications.verified_at` **and** `users.email_verified_at` in one trx. | none (token in body) |
| `POST /auth/resend-verification` | Invalidate the user's prior outstanding token, mint a fresh one, hand it to the (async) notification path. **No account enumeration** — always `200`. | none (email in body) |

## Locked (contract / security.md / §18)
- **No enumeration on resend:** always `200 SuccessMessage` whether or not the email exists / is already
  verified. Rate-limited (email-bombing surface, §14) — reuse `lib/http/rate-limit.ts`.
- **verify-email is single-use + expiring:** `410` if the token is expired or already used; `400` if malformed.
- **Tokens hashed at rest** (`token` column stores SHA-256; raw token only travels to the user's email).
  Never log the raw token.
- **Idempotency** on both POSTs (§10) — neither returns a secret in its body (`verify-email`→UserResponse,
  `resend`→`{message:"ok"}`), so replay is safe (unlike login/refresh, ADR 0008). Middleware order
  `idempotency → rateLimit` (auth precedent).
- **Notifications never block** (§18): `issue`/`resend` return the raw token to the notification path; the
  email send is fire-and-forget and its failure must not fail the request.

## Decisions I'm baking (would otherwise be Open Questions)
1. **"Invalidate any prior one" (resend) = delete the user's outstanding unverified rows, then insert the
   new token, in one trx.** The `email_verifications` schema has only `verified_at` (no revoked/superseded
   column); hard-deleting prior *unverified* rows for the user is the clean way to guarantee a single
   outstanding token (these are ephemeral tokens with no audit requirement). `verify-email` then only ever
   finds the latest.
2. **TTL:** keep the `EMAIL_VERIFICATION_TTL = "24h"` module constant the auth slice introduced (no env var
   churn for MVP); promotion to `env` is a documented future option.
3. **verify-email sets both timestamps atomically:** `email_verifications.verified_at = NOW()` and
   `users.email_verified_at = NOW()` in the same trx; if the user is `pending` we do **not** auto-activate —
   status transitions to `active` are owned by admin/Care (Integration Case 1), not by email verification.
   Verifying email and activating the account are deliberately separate (a `pending` doctor stays `pending`
   until verified by Care). Confirm this holds: verify-email only sets `email_verified_at`, never `status`.
4. **Already-verified email on verify-email:** treat a token whose row is already consumed as `410` (used).
   A second verify with a *fresh* valid token when `users.email_verified_at` is already set → idempotent
   `200` (no-op re-confirm) OR `410`? Bake: if the user is already verified, return `200` (benign), do not error.
5. **resend for an already-verified account:** still returns `200` (no enumeration) but issues **no** token.

## Non-goals
Register-time issuance (already built as the `auth` seam), account status transitions (modules 5/6),
password flows (module 4), actually sending the email (async notification service, §18), `/internal/*`.

## Build order (§17)
(email_verifications migration already exists) → extend repository (`findByToken`/`findByTokenHash`,
`markVerified`, `deleteOutstandingForUser`, `insert` already via seam) → extend `EmailVerificationService`
(`verify(rawToken)`, `resend(email)`; keep `issue`) → response reuse (`UserResponseDto`) →
controller (`verifyEmail`, `resendVerification`) → routes (mount on `/auth`) → DI/routes → tests → CURL.
Needs a read of the user by email (for resend) and by id (to set `email_verified_at`) — via a user-reader
seam (the `UserReaderService` sessions introduces, or `auth`'s user repository through a service), never a
cross-module repo import (§5).
