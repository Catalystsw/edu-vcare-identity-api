---
title: "Password Management — Brainstorm"
owner: identity-team
service: identity-service
module: password-management
status: draft
diataxis: explanation
last_verified: 2026-07-28
tags: [password-management, brainstorm, module, user-story-2]
related: [security, data-model, sessions-tokens]
---

# Password Management — Brainstorm

**User Story 2, module 4 of 6 (first of US2).** Owns the `password_resets` table and the three password
flows. Reuses argon2id hashing (from `auth`), the reset/session-revocation machinery (`sessions`), and
the user-read seam.

> Note-and-move-on brainstorm; contract + security.md specify behavior. Decisions pre-resolved.

## Scope
| Endpoint | Job | Auth |
|---|---|---|
| `POST /auth/forgot-password` | Issue a single-use reset token if the account exists. **Always 200** (no enumeration). Rate-limited. | none |
| `POST /auth/reset-password` | Consume token → set new argon2id hash → **revoke ALL sessions**. `410` if expired/used. Rate-limited. | none |
| `POST /auth/change-password` | Verify current password → set new → **revoke OTHER sessions** (keep the caller's). | authenticate |

## Locked (contract / security.md / ADR 0002)
- **No enumeration** on forgot-password: identical `200 SuccessMessage` whether or not the email exists.
- **Single-use + expiring** reset tokens; hashed at rest; `410 TokenExpiredOrUsed` on reuse/expiry.
- **reset-password revokes ALL sessions** (`SessionService.revokeAllForUser`); **change-password revokes
  OTHERS** (keep current). Both are the security half — a password change must not leave old sessions live.
- **argon2id** hashing reused from `auth` — never log plaintext/hash.
- **Idempotency** on all three POSTs (§10; secret-free bodies → replay-safe, unlike login/refresh ADR 0008),
  order `idempotency → rateLimit`. **Rate-limited:** forgot-password + reset-password (§14).

## Decisions I'm baking
1. **New migration `create_password_resets`** — columns per [data-model.md](../architecture/data-model.md):
   `id BIGSERIAL PK`, `user_id BIGINT NOT NULL` (FK→users, ON DELETE CASCADE, covering `idx`), `token
   VARCHAR(255) NOT NULL` (SHA-256 at rest, `idx_password_resets_token`), `expires_at TIMESTAMPTZ NOT
   NULL`, `used_at TIMESTAMPTZ`, `created_at`. Follow the `write-migration` skill.
2. **Password hashing seam:** extract/reuse a `PasswordService` in `app/auth/` (`hash(pw)` / `verify(hash,pw)`
   over `env.argon2`) if `auth` doesn't already expose one; password-management calls it, never re-implements
   argon2. (Dev: locate where `auth.service` hashes today and promote it to a shared service if inline.)
3. **User read/write seams (auth-owned, acyclic):** `UserReaderService.findLiveByEmail` (added by module 3)
   for forgot-password; `UserWriterService.setPasswordHash(userId, hash, conn)` — NEW, mirrors
   `markEmailVerified` — for reset/change. Keeps `users` owned by `auth`.
4. **change-password "revoke others":** add `SessionService.revokeAllExcept(userId, keepRawToken, conn)`
   (revokes every active row except the one whose hash matches the caller's refresh cookie). reset-password
   uses the existing `revokeAllForUser`.
5. **forgot-password invalidation:** delete the user's outstanding unused reset rows, then insert the fresh
   one (one trx) — single outstanding token, mirrors email-verification resend.
6. **reset/forgot issue the raw token to the async notification hook** (never logged); sending is out of scope (§18).

## Non-goals
Email sending (async, §18), admin-driven password ops, `/users/*`, `/internal/*`.

## Build order (§17)
`create_password_resets` migration → repository (`insert`, `findByToken`, `markUsed`,
`deleteOutstandingForUser`) → `PasswordResetService`/module service (`forgot`, `reset`, `change`) +
`UserWriterService.setPasswordHash` + `SessionService.revokeAllExcept` → DTOs → controller → routes
(`/auth`) → DI/routes → tests → CURL.
