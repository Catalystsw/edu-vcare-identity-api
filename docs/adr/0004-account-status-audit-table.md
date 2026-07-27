---
title: "ADR 0004: Account-status audit table (user_status_events)"
owner: identity-team
service: identity-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, data-model, audit, status]
related: [data-model, integration, security]
---

# ADR 0004 — Account-status audit table (`user_status_events`)

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** identity-team

## Context
`StatusUpdateRequest` already accepts an optional `reason` (e.g. why a doctor was rejected or an account
suspended), but **no Identity table stored it** — the reason was silently dropped. In a healthcare/safety
domain, "why, when, and by whom was this account suspended or rejected?" must be answerable after the
fact. Care owns its own `audit_logs` (clinical actions), which is a different concern and a different
owner under the single-writer rule — Identity's account-state transitions need their own trail.

## Decision
Add an **append-only** `user_status_events` table, written by **one insert inside the existing
status-change transaction** (so the audit row and the `users.status` update are all-or-nothing):

```
user_status_events
  id BIGSERIAL PK
  user_id BIGINT NOT NULL  (fk_user_status_events_user_id → users(id) ON DELETE CASCADE)
  from_status VARCHAR(20) NOT NULL CHECK (from_status IN ('pending','active','suspended','rejected'))
  to_status   VARCHAR(20) NOT NULL CHECK (to_status   IN ('pending','active','suspended','rejected'))
  reason  VARCHAR(500)
  actor   VARCHAR(255) NOT NULL   -- admin public_id, or 'care-service' for internal calls
  source  VARCHAR(20)  NOT NULL CHECK (source IN ('public','internal'))
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  idx_user_status_events_user_id (user_id, created_at)   -- history for a user, newest first
```

`actor` is resolved **server-side** (from the verified JWT for `/users/:id/status`, or the service
identity for `/internal/users/:id/status`) — never from client input, consistent with the
never-trust-`X-User-Id` rule.

## Consequences
- ➕ Full, queryable transition history — supports compliance and incident review (e.g. every
  suspension of a given doctor).
- ➕ Reason is captured for both the admin path and the internal (Care) path, tagged by `source`.
- ➕ Append-only + inside the status transaction → the audit cannot silently disagree with `users.status`.
- ➖ One extra insert per status change (negligible — status changes are rare).
- ➖ A fifth owned table to migrate and maintain; retention is unbounded by design (audit), but volume
  is tiny.

## Alternatives considered
- **Columns on `users` (`status_reason`, `status_changed_at`, `status_changed_by`)** — cheaper, but
  keeps only the latest transition; prior suspensions are lost. Rejected — history is the point.
- **Don't persist (log line only)** — simplest, but the reason is unrecoverable after log rotation.
  Rejected given the domain.
