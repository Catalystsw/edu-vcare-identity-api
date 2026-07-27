---
title: Bootstrap (service scaffold) — Manual QA
owner: identity-team
service: identity-service
module: bootstrap
status: complete
diataxis: how-to
last_verified: 2026-07-23
tags: [module, bootstrap, qa, verification]
related: [spec, tasks, brainstorm]
---

# Bootstrap — Manual QA / Verification

Recorded evidence for the scaffold. Reproduce from the repo root.

## Automated checks (run 2026-07-23)
| Check | Command | Result |
|---|---|---|
| Dependency install | `npm install` | ✅ 539 packages, lockfile generated |
| Type safety | `npm run typecheck` | ✅ pass (no errors) |
| Build | `npm run build` | ✅ `dist/` emitted (app.js, server.js, routes.js, lib/, pkg/, migrations/) |
| Unit tests | `npm test` | ✅ 2 suites, **13 tests pass** (pkg/time, lib/response) |
| Lint | `npm run lint` | ✅ exit 0, no errors |

## Not executed (requires live infra)
`npm run test:integration` (the `/api/health` supertest) needs Postgres + Redis running and a valid
`.env.test`. To run it:
```bash
docker compose up -d postgres redis
cp .env.test.example .env.test    # ensure DATABASE_URL/REDIS_URL point at the compose services
npm run migrate
npm run test:integration
```
Expected: `GET /api/health` → `200 {"status":"ok","dependencies":{"postgres":"up","redis":"up"}}`.

## Manual smoke (once .env + infra are up)
```bash
docker compose up -d postgres redis
npm run migrate
npm run dev
curl -i http://localhost:3000/api/health      # → 200 {"status":"ok",...}
# stop redis, curl again → 503 {"status":"degraded","dependencies":{"redis":"down",...}}
```

## Notes / follow-ups
- dotenv v17 prints an informational tip line during tests (cosmetic).
- The health probe races DB + Redis pings in parallel and reports per-dependency status.
- No business endpoints exist yet — those are added per module (`/construct-spec` → `/develop`) and
  wired at `src/routes.ts`.
