---
title: "Auth — Manual QA"
owner: identity-team
service: identity-service
module: auth
status: blocked-infra
diataxis: how-to
last_verified: 2026-07-28
tags: [auth, manual-qa, module, user-story-1]
related: [spec, api]
---

# Auth — Manual QA

> **Status: BLOCKED — pending infrastructure.** Manual QA requires a running server + Postgres + Redis.
> This environment has **no Docker and no local Postgres/Redis binaries**, so the endpoints could not be
> exercised live. Automated coverage stands in for now: **unit tests are green (`npm test`)** and the
> **integration suite** (`tests/integration/auth.test.ts`) reproduces the full HTTP lifecycle and every
> edge below — it just needs infra to execute.

## To run this QA (once infra is available)
```bash
docker compose up -d postgres redis   # start dependencies
npm run migrate                        # apply migrations
npm run dev                            # boot the server on :3000
npm run test:integration               # OR exercise the curls below by hand
```

## Endpoints to verify (curl)
`POST /auth/register`, `PATCH /auth/me`, and `POST /auth/logout` require an `Idempotency-Key` header.
**`POST /auth/login` does NOT** — it is exempt from idempotency (it mints a fresh session each call; caching
its cookie response would store the raw refresh token at rest). Cookies are httpOnly — use
`-c cookies.txt -b cookies.txt`.

```bash
BASE=http://localhost:3000/api

# 1. Register (expect 201, status "pending", NO cookies)
curl -si $BASE/auth/register -H 'Content-Type: application/json' -H 'Idempotency-Key: reg-1' \
  -d '{"email":"sam@example.com","password":"password123","fullName":"Sam Rivera","role":"patient","timezone":"Africa/Cairo","locale":"en"}'

# 2. Register duplicate email (expect 409 EmailInUse)
curl -si $BASE/auth/register -H 'Content-Type: application/json' -H 'Idempotency-Key: reg-2' \
  -d '{"email":"sam@example.com","password":"password123","fullName":"Sam Rivera","role":"patient","timezone":"Africa/Cairo","locale":"en"}'

# 3. Register as admin (expect 400 ValidationError — self-registration is patient/doctor only)
curl -si $BASE/auth/register -H 'Content-Type: application/json' -H 'Idempotency-Key: reg-3' \
  -d '{"email":"x@example.com","password":"password123","fullName":"X","role":"admin","timezone":"Africa/Cairo","locale":"en"}'

# 4. Login (expect 200, sets access_token + refresh_token cookies) — NO Idempotency-Key needed
curl -si $BASE/auth/login -c cookies.txt -H 'Content-Type: application/json' \
  -d '{"email":"sam@example.com","password":"password123"}'

# 5. Login wrong password (expect 401 InvalidCredentials — identical body to unknown email)
curl -si $BASE/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"sam@example.com","password":"wrongpass1"}'

# 6. GET own profile (expect 200, own record only)
curl -si $BASE/auth/me -b cookies.txt

# 7. PATCH own profile (expect 200)
curl -si -X PATCH $BASE/auth/me -b cookies.txt -H 'Content-Type: application/json' -H 'Idempotency-Key: me-1' \
  -d '{"fullName":"Sam R."}'

# 8. PATCH forbidden key (expect 400 — role/status/email not accepted)
curl -si -X PATCH $BASE/auth/me -b cookies.txt -H 'Content-Type: application/json' -H 'Idempotency-Key: me-2' \
  -d '{"role":"admin"}'

# 9. Missing Idempotency-Key on an idempotent POST (expect 400 IdempotencyKeyRequired) — use register (login is exempt)
curl -si $BASE/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"nokey@example.com","password":"password123","fullName":"No Key","role":"patient","timezone":"Africa/Cairo","locale":"en"}'

# 10. GET /auth/me unauthenticated (expect 401 Unauthenticated)
curl -si $BASE/auth/me

# 11. Logout (expect 200, cookies cleared)
curl -si $BASE/auth/logout -b cookies.txt -c cookies.txt -X POST -H 'Idempotency-Key: out-1'
```

## Results
_Pending infra — fill in the observed status codes + envelope bodies when run against a live stack._
