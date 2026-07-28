---
title: "Sessions — Brainstorm"
owner: identity-team
service: identity-service
module: sessions
status: draft
diataxis: explanation
last_verified: 2026-07-28
tags: [sessions, brainstorm, module, user-story-1]
related: [sessions-tokens, security, data-model, integration]
---

# Sessions — Brainstorm

**User Story 1, module 2 of 4.** Owns the **refresh-token lifecycle**: rotation, reuse detection →
family revocation, the session list/revoke surfaces, and the `revokeAllForUser` primitive that
password-management (module 4) and suspension (modules 5/6) depend on. Builds directly on the
`SessionService.issue` / `revokeCurrent` seams and the `refresh_tokens` table that `auth` shipped.

> Note-and-move-on brainstorm — the contract + ADR 0002 + sessions-tokens.md fully specify behavior.
> Decisions below are pre-resolved so the spec is unblocked (autonomous run).

## Scope (this module)
| Endpoint | Job |
|---|---|
| `POST /auth/refresh` | Validate presented refresh token → revoke it → issue a fresh access+refresh pair (same family). Reuse of a revoked token → **revoke the whole family** → 401. |
| `GET /users/:id/sessions` | List a user's active sessions (owner **or** admin); mark the calling session `current: true`. |
| `DELETE /users/:id/sessions` | Revoke ALL of a user's sessions (owner or admin) — "log out everywhere". |

Plus the **exposed service primitive** `SessionService.revokeAllForUser(userId, conn?)` — consumed by
password reset/change (module 4) and account suspension (modules 5 & 6, Integration Case 3). Not an
endpoint; a cross-module seam like `issue`/`revokeCurrent`.

## Locked decisions (from contract / ADR 0002 / sessions-tokens.md)
- **Rotation is one transaction:** revoke the presented row (`revoked_at = NOW()`) and insert the new
  row atomically; only SHA-256 hashes stored; new access JWT minted via `signAccessToken`.
- **Reuse detection:** if the presented token's hash matches a row that is **already revoked**, that is
  theft/replay → revoke every row sharing its `family_id` → `401 InvalidToken`. (ADR 0002)
- **Ownership, not just role:** `/users/:id/sessions` is **owner-or-admin**. `authenticate` +
  server-side ownership check (`req.user.userId === :id` OR `req.user.role === 'admin'`), never from
  client input. `restrictTo('admin')` alone is wrong here (it's role-only). `:id` is the internal id
  (matches the JWT `user_id`, decision from the auth spec).
- **Cookies:** refresh rotation re-issues both httpOnly cookies via `setAuthCookie`; `/auth/refresh`
  reads the `refresh_token` cookie (`REFRESH_COOKIE`).
- **These routes are owned by `sessions`** (mounted under `/users/:id/sessions` and `/auth/refresh`),
  so module 5 (`users`) never reaches into the refresh-token table — it calls `SessionService`.

## Decisions I'm baking (would otherwise be Open Questions)
1. **Add `family_id UUID NOT NULL` to `refresh_tokens`.** ADR 0002's "family" needs a column; the table
   `auth` shipped has none. `issue` sets a fresh `family_id` (new login = new family); `rotate` carries
   the parent's `family_id` onto the child. Add `idx_refresh_tokens_family_id` (covers family revocation).
   Since `refresh_tokens` was introduced in this same **unreleased** batch and has never been applied,
   edit the `create_refresh_tokens` migration **in place** (consistent with the auth fix that dropped a
   redundant index in place) rather than appending an ALTER. Update `data-model.md` to match.
2. **Update `SessionService.issue`** (built in the auth slice) to set `family_id`. This changes a file
   `auth` created — verify auth's unit tests still pass after the change.
3. **`current` flag:** the listed session whose `token_hash` matches the presented refresh cookie.
4. **Expired/revoked rows** are excluded from `GET /users/:id/sessions` (active = `revoked_at IS NULL AND expires_at > NOW()`).
5. **Refresh with no/blank cookie** → `401` (same envelope as invalid), no enumeration.

## Non-goals
Login/register/logout (auth, done), verify/resend (module 3), password flows (module 4), the admin
status change that *triggers* suspension (modules 5/6 — they call `revokeAllForUser`), `/internal/*`.

## Build order (CLAUDE.md §17)
Migration edit (family_id) → extend refresh-token repository (findByHash, insert w/ family, revokeById,
revokeFamily, revokeAllForUser, listActiveForUser) → extend `SessionService` (rotate, list, revokeAll,
issue+family) → session response DTO → controller (refresh, listSessions, revokeSessions) → routes
(mount `/auth/refresh` + `/users/:id/sessions`) → wire DI/routes → tests → manual CURL.
