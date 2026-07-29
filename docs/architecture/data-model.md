---
title: Architecture — Data Model
owner: identity-team
service: identity-service
status: stable
diataxis: reference
last_verified: 2026-07-28
tags: [architecture, data-model, schema, reference]
related: [overview, sessions-tokens, security]
---

# Architecture — Data Model

Five owned tables. Conventions follow the **`write-migration`** skill: `id BIGSERIAL` PK, external
`public_id UUID`, all timestamps `TIMESTAMPTZ` (UTC), soft-delete `deleted_at` on accounts, enum-likes
as `VARCHAR CHECK (...)` matching `enums.ts`, every FK gets a named constraint **and** a covering
index. Every schema change is an append-only migration. Passwords/tokens are stored **hashed**, never
plaintext.

## `users`
The account record — the platform's answer to "who is this and may they act".

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | Internal integer PK. Exposed in the `User` response per the contract (`User.id`, `int64`) alongside `public_id`, and it is the id the API routes address: path params are typed `integer, minimum 1` and parsed by `parseIdParam` (e.g. `GET /users/:id`, `PATCH /internal/users/:id/status`). |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | Stable external/UUID identifier surfaced in the `User` response and used as the opaque session id for `/users/:id/sessions`. `uq_users_public_id` (the UNIQUE btree also serves public-id lookups). |
| `email` | `VARCHAR(255) NOT NULL` | Login identity; stored lower-cased. Unique among live rows (partial index). |
| `phone` | `VARCHAR(32)` | Nullable; optional contact. |
| `password_hash` | `VARCHAR(255) NOT NULL` | argon2id (bcrypt fallback). Never logged or returned. |
| `full_name` | `VARCHAR(255) NOT NULL` | Display name. |
| `avatar_url` | `TEXT` | Nullable. |
| `role` | `VARCHAR(20) NOT NULL CHECK (role IN ('patient','doctor','admin'))` | Carried in the JWT. |
| `status` | `VARCHAR(20) NOT NULL CHECK (status IN ('pending','active','suspended','rejected'))` | Carried in the JWT; drives local authorization in Care. |
| `email_verified_at` | `TIMESTAMPTZ` | Nullable — set when email is verified. |
| `timezone` | `VARCHAR(64) NOT NULL` | IANA tz; rendering happens in-app, never in a column. |
| `locale` | `VARCHAR(16) NOT NULL` | e.g. `en`, `ar`. |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | |
| `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | |
| `deleted_at` | `TIMESTAMPTZ` | Soft-delete; nullable, no default. |

**Constraints & indexes**
- `uq_users_public_id UNIQUE (public_id)` — the UNIQUE btree also serves public-id lookups (no separate index).
- `CREATE UNIQUE INDEX uq_users_email ON users (email) WHERE deleted_at IS NULL;` — one live account
  per email; a soft-deleted row does not block re-registration.
- `CREATE INDEX idx_users_created_at_id ON users (created_at, id) WHERE deleted_at IS NULL;` — serves
  the admin keyset list `GET /users` (`ORDER BY created_at DESC, id DESC` + keyset predicate); the
  `(created_at, id)` order matches sort + tiebreak so each page is a range scan, not a full scan + sort.
  Partial to mirror the query's `deleted_at IS NULL` filter.
- `idx_users_status` — admin/list filtering by account status.

## `refresh_tokens`
One row per issued refresh token; rotation writes a new row and revokes the old. Sessions are these
rows. See [sessions-tokens.md](./sessions-tokens.md).

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | External session id (for `/users/:id/sessions`). |
| `user_id` | `BIGINT NOT NULL` | Owner. |
| `token_hash` | `VARCHAR(255) NOT NULL` | Hash of the refresh token; the raw token is never stored. |
| `family_id` | `UUID NOT NULL` | Refresh-token family (one login = one family); rotation inherits the parent's, reuse detection revokes the whole family. App-generated (UUID v4), no default. See [sessions-tokens.md](./sessions-tokens.md). |
| `expires_at` | `TIMESTAMPTZ NOT NULL` | Absolute expiry. |
| `revoked_at` | `TIMESTAMPTZ` | Nullable; set on rotation, logout, reuse-detection, or suspension. |
| `device_info` | `VARCHAR(255)` | Nullable; user-agent / device label for the sessions list. |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | |

**Constraints & indexes**
- `fk_refresh_tokens_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`.
- `idx_refresh_tokens_user_id` — list/revoke a user's sessions; covers the FK.
- `idx_refresh_tokens_token_hash` — validate a presented refresh token on `/auth/refresh`.
- `idx_refresh_tokens_family_id` — revoke an entire token family on reuse detection (ADR 0002).
- `uq_refresh_tokens_public_id UNIQUE (public_id)`.

## `password_resets`
Short-lived, single-use password-reset tokens.

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `user_id` | `BIGINT NOT NULL` | Owner. |
| `token` | `VARCHAR(255) NOT NULL` | Single-use secret (hashed at rest). |
| `expires_at` | `TIMESTAMPTZ NOT NULL` | Absolute expiry. |
| `used_at` | `TIMESTAMPTZ` | Nullable; set when consumed so it cannot be reused. |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | |

**Constraints & indexes**
- `fk_password_resets_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`.
- `idx_password_resets_user_id` — covers the FK.
- `idx_password_resets_token` — look up a reset by its token on `/auth/reset-password`.

## `email_verifications`
Short-lived email-verification tokens.

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `user_id` | `BIGINT NOT NULL` | Owner. |
| `token` | `VARCHAR(255) NOT NULL` | Single-use secret (hashed at rest). |
| `expires_at` | `TIMESTAMPTZ NOT NULL` | Absolute expiry. |
| `verified_at` | `TIMESTAMPTZ` | Nullable; set when consumed. |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | |

**Constraints & indexes**
- `fk_email_verifications_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`.
- `idx_email_verifications_user_id` — covers the FK; find a user's outstanding verification.
- `idx_email_verifications_token` — look up a verification by its token on `/auth/verify-email`.

## `user_status_events`
Append-only audit of every account-status transition (suspension/rejection reason, actor, when). Written
by **one insert inside the status-change transaction**, so the audit row and the `users.status` update
are all-or-nothing. Distinct from Care's `audit_logs` (clinical actions, different owner). See
[ADR 0004](../adr/0004-account-status-audit-table.md).

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `user_id` | `BIGINT NOT NULL` | Subject of the transition. |
| `from_status` | `VARCHAR(20) NOT NULL CHECK (from_status IN ('pending','active','suspended','rejected'))` | Status before the change. |
| `to_status` | `VARCHAR(20) NOT NULL CHECK (to_status IN ('pending','active','suspended','rejected'))` | Status after the change. |
| `reason` | `VARCHAR(500)` | Nullable; rejection/suspension note from `StatusUpdateRequest.reason`. |
| `actor` | `VARCHAR(255) NOT NULL` | Admin `public_id` (public path) or `'care-service'` (internal path). Resolved server-side, never from client input. |
| `source` | `VARCHAR(20) NOT NULL CHECK (source IN ('public','internal'))` | Which surface drove the change. |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | |

**Constraints & indexes**
- `fk_user_status_events_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`.
- `idx_user_status_events_user_id (user_id, created_at)` — a user's transition history, newest first; covers the FK.

## Notes
- **No `SELECT *`** in repositories; each repo declares a `<MODULE>_COLUMNS` const.
- **No N+1** on `/internal/users?ids=` — batch with a single `WHERE id IN (...)` (`whereIn`).
- Money rules (INT minor units) are not applicable here but the platform convention stands.
