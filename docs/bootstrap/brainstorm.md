---
title: Bootstrap (service scaffold) — Brainstorm
owner: identity-team
service: identity-service
module: bootstrap
status: complete
diataxis: explanation
last_verified: 2026-07-23
tags: [module, bootstrap, scaffold, infrastructure]
related: [spec, tasks, manual-qa]
---

# Bootstrap — Brainstorm / Story

## The story
> As the Identity team, before we can build any business module (users, auth, sessions) we need the
> **application skeleton and cross-cutting infrastructure** in place: config/env, DI, DB + Redis
> connections, logging, error handling, the response/pagination helpers, idempotency, correlation,
> validation, the auth middleware, service-token plumbing, the app/server/routes bootstrap, a health
> endpoint, migrations harness, docker, CI, and the testing environment — so that every subsequent
> module plugs into a consistent, tested foundation.

This is a **cross-cutting infra module** (not a domain bounded context). It is scoped to Identity's own
internals (service-altitude; the platform deployment/capacity conventions live in the hub).

## Intent & scope
- **In:** `src/lib/*`, `src/pkg/*`, `src/app.ts`/`server.ts`/`routes.ts`, `src/app/health`, an initial
  migration, `tests/*` + jest configs + `.env.test`, `Dockerfile` + `docker-compose.yml`, GitHub Actions
  CI, eslint/prettier, README.
- **Out:** every business module (users, auth, sessions, internal) — those follow via
  `/construct-spec` + `/develop`, plugging into `src/routes.ts` and the DI container.

## Decisions taken (with rationale)
1. **Structure mirrors `quickbite-core-service`** (the reference), which already encodes the CLAUDE.md
   `app/lib/pkg` architecture. Where the reference conflicts with CLAUDE.md, CLAUDE.md wins.
2. **Simple role guard, NOT dynamic RBAC.** The reference ships a permission-cache RBAC
   (`lib/auth/rbac.ts`); we deliberately **did not** port it. We use `authenticate` +
   `restrictTo(...roles)` (an allow-list of roles per route). Ownership is resolved server-side in
   services, never here. (User instruction + CLAUDE.md §14.)
3. **Asymmetric RS256 for JWTs.** Identity holds the private key and signs; it also holds the public key
   to verify. Other services get only the public key (hub ADR 0007). Refresh tokens are opaque + hashed
   (module concern, not scaffolded here).
4. **Run mode: autonomous; scope: infra-only** (confirmed with the user before starting).
5. **Secrets are zod-validated with no defaults** (§8); non-secrets may default.

## Open questions
None outstanding. Business-module design is already captured in `docs/system-design.md` + the
`architecture/*` shards and `contracts/openapi.yaml`.

## Process note (transparency)
This scaffold was built partly by a background agent and partly inline after the agent hit a repeated
stream-watchdog stall. It was then verified from scratch (typecheck/build/test/lint). See
[manual-qa.md](./manual-qa.md).
