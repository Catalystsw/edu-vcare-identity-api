---
title: Identity & Access Service — Quickstart
owner: identity-team
service: identity-service
status: stable
diataxis: tutorial
last_verified: 2026-07-23
tags: [tutorial, getting-started]
related: [runbook, system-design, api]
---

# Quickstart (tutorial)

Learning-oriented happy path: from zero to a first authenticated request
(**register → verify → login → `/auth/me`**).

> ⚠️ Docs-scaffold repo: application code is added later by the `/develop` workflow. Commands marked
> `(planned)` show the intended shape; the HTTP surface is already fixed by
> [`contracts/openapi.yaml`](../contracts/openapi.yaml).

## 1. Prerequisites
Node 20+, PostgreSQL 16, Redis 7 running locally.

## 2. Configure & run
```bash
cp .env.example .env    # DATABASE_URL, REDIS_URL, JWT_* keys, ARGON2_*, SERVICE_JWT_*, SERVICE_CLIENT_*
npm install             # (planned)
npm run migrate         # (planned) creates users, refresh_tokens, password_resets, email_verifications
npm run dev             # (planned) starts on PORT
```
Check it is alive: `curl http://localhost:$PORT/api/health` → `{"status":"ok"}`.

## 3. Register an account
Creates a `pending` account and issues an email-verification token.
```bash
curl -X POST http://localhost:$PORT/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"sam@example.com","password":"Str0ngPass!23","fullName":"Sam Rivera","role":"patient","timezone":"Africa/Cairo","locale":"en"}'
```
Expect `201` and a user with `status: "pending"`.

## 4. Verify the email
In development the verification token is surfaced in the logs / dev mailbox. Consume it:
```bash
curl -X POST http://localhost:$PORT/auth/verify-email \
  -H "Content-Type: application/json" \
  -d '{"token":"<verification-token>"}'
```
Expect `200`; the account's `email_verified_at` is now set.

## 5. Log in
Sets an httpOnly access cookie and issues a rotating refresh token (also a cookie).
```bash
curl -X POST http://localhost:$PORT/auth/login \
  -c cookies.txt \
  -H "Content-Type: application/json" \
  -d '{"email":"sam@example.com","password":"Str0ngPass!23"}'
```
Expect `200`. The `-c cookies.txt` saves the httpOnly cookies for the next call.

## 6. Make your first authenticated request
```bash
curl http://localhost:$PORT/auth/me -b cookies.txt
```
Expect `200` with the public profile (no `password_hash`). The access token carried `user_id, role,
status` — this is exactly what Care reads locally to authorize, with no call back to Identity.

## Next
- Endpoint reference → [architecture/api.md](./architecture/api.md) + [`contracts/openapi.yaml`](../contracts/openapi.yaml)
- Understand tokens & sessions → [architecture/sessions-tokens.md](./architecture/sessions-tokens.md)
- Understand the design → [system-design.md](./system-design.md)
