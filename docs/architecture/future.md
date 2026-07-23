---
title: Architecture — Future / Deferred
owner: identity-team
service: identity-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, future, roadmap]
related: [overview, integration, system-design]
---

# Architecture — Future / Deferred

What is intentionally **not** built in the MVP, and the shape it will take when it lands. Nothing here
is a commitment to a date; it records design intent so future work stays consistent.

## Phase-2 AI & Retrieval service authenticates here
A future **AI / Retrieval** service will authenticate against **Identity** exactly as Care does —
validating Identity-issued JWTs locally with the shared public key, and using the **service-token**
exchange for any `/internal/*` needs. Crucially, the AI service authenticates **without touching
Care's database**: Identity remains the single authentication authority, so adding a third service is
an integration exercise, not a rewrite. This is the payoff of keeping auth centralized and
JWT-validation local.

## Events / AsyncAPI (future)
The MVP emits **no events** — all cross-service interaction is synchronous (`/internal/*` + local JWT
validation). When the platform adds a message bus, Identity would publish account-lifecycle events
(e.g. `user.suspended`, `user.verified`, `user.deleted`) so consumers react without polling. At that
point this repo gains a `contracts/asyncapi.yaml` (the events source of truth) alongside
`openapi.yaml`, and the service card's **Emits** section fills in. Until then, Case 3 suspension is
delivered synchronously and **must not degrade** (see [integration.md](./integration.md)).

## Out of scope (owned elsewhere or later)
- Clinical / marketplace domain — **Care**.
- Payments, prescriptions, labs, the video provider, SMS/WhatsApp, chat, ratings, group practices,
  mobile apps.
- Advanced auth features (MFA/TOTP, social login, WebAuthn) are candidates but not in the MVP.
