---
title: Architecture — Overview
owner: identity-team
service: identity-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, overview, boundaries]
related: [system-design, integration, data-model]
---

# Architecture — Overview

> **Service-altitude doc.** This describes **Identity's** role and boundaries. For the **platform**
> architecture (system-of-systems, capacity model, deployment topology, NFR/SLO), start at the hub:
> [`../vcare-hub/architecture/overview.md`](../../../vcare-hub/architecture/overview.md). Placement rule:
> [hub ADR 0004](../../../vcare-hub/adr/0004-doc-altitude-split.md).

## Role in the platform
The Virtual Care Platform is two backend services:

- **Identity** (this service) — the **authentication authority**. It owns *who someone is and whether
  they may act*.
- **Care** (`../vcare-care-api`) — the clinical / marketplace domain (doctors, schedules,
  consultations, records).

Identity is the shared foundation every other service authenticates against, **without those services
touching Identity's database**. It issues signed JWTs; Care validates them locally.

## Shape
```
                       ┌───────────────────────── Identity (this service) ─────────────────────────┐
  browser / client ──▶ │  /auth/*   register · login · refresh · logout · verify · password        │
   (httpOnly cookie)   │  /users/*  profile · status · sessions                                     │
                       │       │                                                                    │
                       │       ▼                                                                    │
                       │  argon2id · JWT sign (private key) · rotating refresh · Redis sessions     │
                       │       │                                                                    │
                       │  PostgreSQL: users · refresh_tokens · password_resets · email_verifications│
                       │                                                                            │
                       │  /internal/*  (service token only, network-isolated) ◀── Care             │
                       └────────────────────────────────────────────────────────────────────────────┘
                                     │ shared PUBLIC key
                                     ▼
                       Care validates Identity's JWTs LOCALLY (no per-request call)
```

## What it owns
- The **`users`** account record: email, phone, password hash, name, avatar, role, status,
  verification state, timezone/locale, soft-delete.
- **`refresh_tokens`** — the session-bearing rotating refresh tokens (hashed, with device info).
- **`password_resets`** and **`email_verifications`** — short-lived, single-use tokens.

## What it never touches
- Anything clinical or marketplace: doctors, schedules, consultations, medical records, ratings — that
  is **Care**. Identity stores no clinical or marketplace data.
- Payments, prescriptions, labs, the video provider, SMS/WhatsApp, chat, mobile apps, the Phase-2 AI
  service. See [future.md](./future.md).

## Boundaries this service holds
- **JWTs are validated by others locally.** Identity signs with a private key; Care holds only the
  public key. Authorization decisions (role + status) are made from the token, off Identity's request
  path. See [sessions-tokens.md](./sessions-tokens.md).
- **`/internal/*` is the only cross-service data door.** It accepts **only service tokens**, rejects
  user tokens, is network-isolated from the public internet, and never trusts a caller-supplied
  `X-User-Id`. See [integration.md](./integration.md).
- **No cross-service DB reads.** Care never queries Identity's tables; it calls `/internal/*` or reads
  the JWT.
