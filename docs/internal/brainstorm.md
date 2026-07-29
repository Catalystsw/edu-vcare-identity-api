---
title: "Internal (Service-to-Service) — Brainstorm"
owner: identity-team
service: identity-service
module: internal
status: draft
diataxis: explanation
last_verified: 2026-07-28
tags: [internal, brainstorm, module, user-story-2, service-token]
related: [integration, security, cross-service-integration]
---

# Internal (Service-to-Service) — Brainstorm

**User Story 2, module 6 of 6 (last).** The network-isolated `/internal/*` surface Care calls. Owns the
service-token exchange and the two service-only user operations. Reuses the existing `lib/service-auth/*`
scaffold and **module 5's `UserStatusService.changeStatus`** (so the status-transition + session-revocation
+ audit logic lives in ONE place).

> Read the **`cross-service-integration`** skill before implementing. Note-and-move-on brainstorm; decisions
> pre-resolved.

## Scope
| Endpoint | Job | Auth |
|---|---|---|
| `POST /internal/auth/token` | Client-credentials exchange → short-lived scoped service token. | none (client_id/secret in body); rate-limited; network-isolated |
| `GET /internal/users?ids=1,2,3` | Batch-hydrate users (≤100) in one `IN` query; degrade-tolerant. | service token + scope `internal.users:read` |
| `PATCH /internal/users/:id/status` | Case 1 (`active`/`rejected`) & Case 3 (`suspended`, revoke-all, MUST NOT degrade). | service token + scope `internal.users:write` |

## Locked (CLAUDE.md §14 / integration.md / ADR 0005 / cross-service-integration skill)
- `/internal/*` accepts **only** service tokens (`requireServiceToken` — exists), **rejects user tokens**,
  is **network-isolated**, and **NEVER trusts a caller-supplied `X-User-Id`** (target is the path `:id`).
- **No static forever-key** — exchange issues short-lived scoped tokens (`issueServiceToken` exists).
- **Batch hydrate: no N+1** (single `whereIn`), missing ids simply absent, **degrade-tolerant** (Case 2).
- **Internal status change reuses `UserStatusService.changeStatus`** with `source='internal'`,
  `actor='care-service'` — Case 3 suspension is one all-or-nothing trx (status + revoke-all + audit) and
  **must not degrade**.
- **Rate-limit** the token exchange (S2S credential abuse). One error envelope; `ServiceUnauthorized` 401
  (missing/invalid/user-token), `ServiceForbidden` 403 (valid token, wrong scope).

## Decisions I'm baking
1. **Scope enforcement middleware (new):** `requireScope('internal.users:read'|':write')` layered AFTER
   `requireServiceToken`; checks `req.service.scope` includes it → else `ServiceForbiddenError` (403).
   Currently `req.service.scope` is captured but nothing enforces it — this closes that gap.
2. **Token-exchange service:** validate `grant_type === 'client_credentials'`, `client_id ===
   env.serviceAuth.clientId`, `client_secret === env.serviceAuth.clientSecret` via a **constant-time**
   compare; on success `issueServiceToken(clientId, ['internal.users:read','internal.users:write'])`;
   invalid creds → `401` (generic). Rate-limited (reuse `lib/http/rate-limit.ts`).
3. **Batch hydrate:** validate `ids` (comma-separated, numeric, 1..100 — mirror the contract regex); one
   `userRepository.findByIds(ids)` (`whereIn`, no SELECT *); map to `UserResponseDto`; return
   `UserListResponse` (no pagination — bounded ≤100 per contract). Degrade-tolerant is the CALLER's concern;
   Identity just answers fast.
4. **Internal status:** `requireServiceToken → requireScope('internal.users:write')`; body =
   `StatusUpdateRequest`; call `UserStatusService.changeStatus(:id, status, reason, 'care-service', 'internal')`.
   Ignore any `X-User-Id`. Idempotency? Internal PATCH is a state change — apply `idempotency({strict})`
   (secret-free body) so Care's retry+backoff (integration.md NFR) is safe.
5. **Routing:** all `/internal/*` behind `requireServiceToken` EXCEPT the exchange itself; add `findByIds`
   to the user repository.

## Non-goals
User-facing auth (`/auth/*`), admin surface transport (module 5 owns `UserStatusService`), email, the
actual network isolation (infra/ALB — operations.md), issuing user JWTs.

## Build order (§17)
(no new table) → add `requireScope` middleware + `findByIds` repo fn → service-token exchange service →
internal-users service (batch hydrate + delegate status to `UserStatusService`) → DTOs (reuse
`UserResponseDto`; `ServiceTokenRequest`/`ServiceTokenResponse` DTOs) → controllers → routes (`/internal`,
`requireServiceToken`+`requireScope`) → DI/routes → tests (incl. user-token-rejected, wrong-scope-403,
>100-ids-400, X-User-Id-ignored, suspend-revokes-all) → CURL.
