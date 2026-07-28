# CLAUDE.md — Identity & Access Service (vcare)

Production-grade guidelines for the **Identity & Access Service** of the Virtual Care Platform.
A standalone **microservice** (its own repo, its own database). These rules are **binding** and override
default behavior. When in doubt, follow them strictly. Backend only — no frontend in this repo.

> Sibling services: **Care** (`../vcare-care-api`) and the docs **hub** (`../vcare-hub`). This repo knows
> only about itself; for cross-service questions start at the hub's `INDEX.md` (see §20).

---

## 1. Mission

Identity owns **who someone is and whether they may act**: accounts, authentication, roles, sessions,
email verification, password management, and account status. It is the shared foundation every other
service authenticates against — **without those services touching Identity's database**.

**Owns:** `User`, `RefreshToken`, `PasswordReset`, `EmailVerification`.
**Issues** the signed JWTs (access + rotating refresh) that Care validates locally with the shared public key.
**Is the authority** for service-to-service tokens (§14) and for the `/internal/users` surface (§14, §19).

**Out of scope (MVP):** anything clinical or marketplace (doctors, schedules, consultations, records) — that is Care. Also: payments, SMS/WhatsApp, the video provider, mobile apps, the Phase-2 AI service. See §18.

---

## 2. Tech stack (locked — do not deviate)

| Concern | Library / Tool |
|---|---|
| Runtime | Node.js + TypeScript (**strict** mode) |
| HTTP | `express` v5+ |
| Validation | `class-validator` + `class-transformer` (DTOs); `zod` (env only) |
| DI | `tsyringe` (symbols) |
| DB | `knex` over `pg` — **query builder + raw SQL only** |
| Cache / sessions | `ioredis` |
| Auth | `jsonwebtoken` (access + refresh); **`argon2`** for password hashing (bcrypt only as a documented fallback) |
| Logging | custom structured-JSON `Logger` |
| Pagination | custom **cursor**-based |
| Idempotency | Redis-backed middleware |
| Testing | Jest + supertest |
| IDs | `uuid` v4 public-facing; `bigserial` PK |

**ORMs (TypeORM, Prisma, Drizzle, Sequelize, Kysely, …) are forbidden.** No new libraries without justification.

---

## 3. Folder structure & strict layering

```
src/
  app.ts server.ts routes.ts
  app/<module>/            # bounded contexts: users, auth, sessions
    controller/ service/ repository/ entity/ dto/ enums.ts errors.ts types.ts routes.ts
  lib/                     # app-aware glue (express, env, DI, middleware)
    auth/ cache/ config/ correlation/ di/ error/ http/ idempotency/ knex/ logger/ redis/ types/ validation/
    service-auth/          # service-token issuance + verification (§14)
  pkg/                     # framework-free, app-agnostic utilities (time.ts, slug.ts, string.ts)
  migrations/              # raw-SQL knex migrations, snake_case
  tests/                   # unit/ + integration/
```

```
app/  ── may import lib, pkg
lib/  ── may import pkg, env; may NOT import app/<module>/* (except via DI tokens at boot)
pkg/  ── pure utilities; NO imports from lib or app, NO env, NO singletons
```

Cross-module calls go through **services**, never another module's repository.

---

## 4. Naming

- **Files** `kebab-case`, one class per file (`refresh-token.service.ts`).
- **TS** `PascalCase` types/classes/enums · `camelCase` vars/methods · `UPPER_SNAKE_CASE` consts + DI token names.
- **DB** tables plural `snake_case`; columns `snake_case`, booleans `is_`; PK `id BIGSERIAL`, FK cols `BIGINT`; `fk_<table>_<col>`, `uq_…`, `chk_…`, `idx_…`; enum-likes `VARCHAR CHECK (col IN (...))` matching `enums.ts`; **money `INT` minor units, never `DECIMAL`**; **timestamps `TIMESTAMPTZ` UTC** (`created_at`, `updated_at`, `<verb>_at`).
- **Routes** plural nouns (`/users`, `/auth`); `PATCH` for partial updates.

See the **`write-migration`** skill for the full DB/datatype/index/constraint playbook.

---

## 5. Module skeleton (every `app/<module>/`)

Same conventions as the platform baseline — summarized; do not deviate:

1. **entity** — plain class, `constructor(Partial<Entity>)`, no decorators, no DB knowledge.
2. **request DTO** — `class-validator` decorated; validated by `validateBody(DTO, req.body)` in the controller.
3. **response DTO** — plain class with static `from(entity)`. **Controllers always return DTOs, never entities.**
4. **repository** — exported **functions** (not classes), each takes optional `conn: Knex = db` for trx composition; a `<MODULE>_COLUMNS` const + private `toEntity(row)`; **never `SELECT *`**.
5. **service** — `@injectable()`, holds business logic, owns transactions, throws `AppError`. Registered in `lib/di/container.ts`.
6. **controller** — `@injectable()`, arrow-function methods; validate → call service → map to DTO → `sendSuccess`; `catch(err){next(err)}`.
7. **routes** — wire middleware (`authenticate`, guards, `idempotency`) to controller methods; resolve controller from DI.
8. **enums** — string enums; values match DB CHECK constraints.
9. **errors** — exported `AppError` **instances** (stable wording + status): `export const InvalidCredentialsError = new AppError("InvalidCredentials", 401);`.
10. **types** — module type aliases (see §6).

## 6. Inline types — forbidden
Never declare `interface`/non-trivial `type` inside service/controller/repository/client/handler/middleware files. Put them in `app/<module>/types.ts` or `lib/<area>/types.ts`.

---

## 7. Database rules
- Migrations are **raw SQL** in `knex.raw` (schema builder forbidden), append-only, `YYYYMMDDHHMMSS_<desc>.ts`, each index commented with the query path it serves.
- **`TIMESTAMPTZ` everywhere** (UTC). **Soft-delete** (`deleted_at TIMESTAMPTZ`) for accounts; partial unique indexes `WHERE deleted_at IS NULL`. **Money `INT`** minor units (n/a for Identity but the rule stands).
- **Every FK** gets a named constraint + a covering index (Postgres does not auto-index FKs).
- **No defaults on critical columns.** `NOT NULL` unless absence is meaningful. Composite index order = equality cols then range col.
- **No N+1** — batch with `whereIn` or JOIN. This matters most on `/internal/users?ids=` (§14).

Full details + datatype table live in the **`write-migration`** skill.

---

## 8. Cross-cutting infra
- **Env** — `zod`-validated in `lib/config/env.ts`; **no defaults on secrets** (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `ARGON2_*`, `SERVICE_JWT_*`, `DATABASE_URL`, `REDIS_URL`). Never add an env var without adding it to the schema.
- **DI** — `tsyringe`, `Symbol.for()` tokens in `lib/di/tokens.ts`, registered in `container.ts`.
- **Logging** — structured JSON, no emojis, include `correlationId`, include stack on errors. **Never log passwords, hashes, tokens, or secrets.**
- **Errors** — throw `AppError(message, statusCode)` from services; never a plain `Error`; never a silent catch. One **error envelope** across the platform (§15).
- **Validation** — every request body through `validateBody(DTO, req.body)`.
- **Transactions** — the **service** owns *when* to open a transaction and repos take `conn`; never nest; all-or-nothing for related writes (e.g. user + verification token). **Use the one shared wrapper `withTransaction(db, work)` from `lib/knex/transaction.ts`** (open→commit, rollback on throw) — do **NOT** hand-roll `db.transaction()`+commit/rollback or copy a private `inTransaction` into a service. The single documented exception is a flow that must commit *then* throw (sessions' refresh-reuse detection), which manages its trx explicitly.
- **Generic infra glue lives in `lib`/`pkg`, never as a duplicated private service method.** Transaction wrappers, constant-time comparison, hashing/token helpers, ms/time math, etc. are app-agnostic (`pkg/`) or app-aware-but-cross-cutting (`lib/`) — a private helper that isn't business logic and could be reused is a smell: promote it. (This rule was added after `inTransaction` and a constant-time compare were each found copy-pasted across services.)
- **Correlation / request id** — middleware assigns `req.correlationId` (from `x-correlation-id` or a new uuid), echoes `X-CorrelationId`, and **propagates it on outbound internal calls** so a request is traceable across services.
- **Health** — `/api/health` verifies DB **and** Redis; 200 ok / 503 degraded.
- **Time** — never inline ms math; use `pkg/utils/time.ts` (`addTime`, `toMs`, `nowSec`, `isPast`) for token `expiresAt`, cookie `maxAge`, etc.

## 9. Pagination
Cursor-based only (never offset). Params `cursor, limit (default 20, max 100), sortBy (default created_at), sortOrder (default desc)`. Fetch `limit + 1` to compute `hasMore`; return `{ success, data, meta:{ nextCursor, hasMore, count } }` via `sendPaginated`. All list endpoints paginated.

## 10. Idempotency
Redis-backed middleware on all state-changing routes (`POST/PUT/PATCH/DELETE`). `idempotency({strict:true})` requires an `Idempotency-Key` header (400 if missing); first request stored (TTL 24h), retries return the cached response. Keys are per-key, not per-user.

## 11. Redis
Idempotency storage, refresh-token/session bookkeeping where applicable, service-token cache, rate-limit counters. Handle Redis failures gracefully; set TTLs; `pingRedis()` in health.

---

## 12. Testing (binding)
- **Unit** (`tests/unit`): isolate one unit, mock collaborators (repos, services, DB, Redis). The **only** place mocks live. Infra-failure scenarios ("DB down → 503") are unit tests. Fast (<100ms).
- **Integration** (`tests/integration`): real HTTP via supertest against the **real** wiring — real services, repositories, DB, Redis. **Never mock repos/services/DB/Redis.** Mock only system-external calls (e.g. the email provider). Seed/clean via real DB; truncate per suite. **Do not put infra mocks in `tests/setup.ts`.**
- Unit-test **every business rule** below; e2e-test the auth flows (register→verify→login→refresh→logout, password reset, suspension-revokes-sessions).

---

## 13. Identity business rules (unit-test each)
1. **Password hashing** with **argon2id** (bcrypt only as a documented fallback); never store or log plaintext/hashes.
2. **Access tokens short-lived; refresh tokens rotate** — every refresh issues a new refresh token and revokes the presented one (detect reuse of a revoked token → revoke the whole family).
3. **Email must be verified** before an account is usable for actions that require it (Care checks `status`; Identity gates verification).
4. **Account status** ∈ `pending | active | suspended | rejected`. Status is carried in the JWT so Care authorizes locally.
5. **Suspension revokes ALL refresh tokens** immediately, so existing sessions die (this is the security-critical half of Integration **Case 3**).
6. **Verification decisions** (`active`/`rejected`) arrive via `PATCH /internal/users/:id/status` from Care (Integration **Case 1**) — Identity owns the account-state transition, Care owns the medical judgment.
7. Ownership: a user reads/edits only their own profile and sessions; admin-only for cross-user status changes.

---

## 14. Security (stricter than baseline)
- **Passwords** — argon2id; never logged.
- **Tokens** — access in httpOnly cookie, short TTL; rotating refresh; secrets via env only, never in code.
- **Service-to-service auth (Identity is the issuer).** Identity exposes a client-credentials exchange: a service presents `SERVICE_CLIENT_ID`/`SECRET` and receives a **short-lived, scoped service token**. Identity's `/internal/*` routes accept **only** service tokens, **reject user tokens**, are **network-isolated** from the public internet, and **never trust a caller-supplied `X-User-Id`**. No static forever-key. See the **`cross-service-integration`** skill.
- **RBAC + ownership on every endpoint**, deny-by-default; role from the verified JWT, ownership resolved server-side (never from client input). See the **`rbac-ownership-guard`** skill.
- **Rate limiting** on login, registration, password-reset, and the token exchange.
- **Security headers** (`helmet`), CORS configured. Signed/expiring URLs for any file surface.

## 15. Error envelope (one across the platform)
Every error response is the same shape: `{ success:false, error:{ code:<ErrorName>, message, correlationId } }`. `code` is the stable `AppError` name (matches `errors.ts`); status is the `AppError` status. Success: `{ success:true, data, meta? }`. Care uses the identical envelope.

## 16. Performance
No N+1 (batch `/internal/users?ids=`); every query index-backed; no `SELECT *`; cursor pagination; hot writes < 200ms p95; long work off the request path.

---

## 17. Implementing a new module (exact order)
1. Migration (table + indexes + FKs + comments) → 2. Entity → 3. Request DTO(s) → 4. Response DTO(s) → 5. Repository fns → 6. Service (register in `container.ts`) → 7. Controller (register) → 8. `routes.ts` → 9. mount in `src/routes.ts` → 10. tests → 11. manual CURL. **One module end-to-end before the next.** Never mark a task done while `npm run typecheck` or its tests fail.

## 18. Out of scope (do not build)
Clinical/marketplace domain (Care) · payments/refunds/insurance · prescriptions/labs · the video provider · SMS/WhatsApp · chat · ratings · group practices · mobile apps · the Phase-2 AI & Retrieval service. Notifications (email) are async and must never block a state change.

---

## 19. Skills — use them

**Project skills** (`.claude/skills/`, this repo):
- **`write-migration`** — before writing/altering any migration (raw SQL, TIMESTAMPTZ, indexes, FKs, soft-delete, exclusion constraints).
- **`cross-service-integration`** — before touching any `/internal/*` endpoint, the service-token flow, or the three integration cases.
- **`rbac-ownership-guard`** — before adding/reviewing any endpoint with role or ownership rules.

**Installed skills** (`.claude/skills/`, from skills.sh) cover the stack — reach for them by topic: `postgresql-best-practices`, `sql-best-practices`, `redis-best-practices`, `express-typescript`, `nodejs-development`, `typescript`, `zod-schema-validation`, `clean-architecture`, `microservices`, `performance-optimization`, `jest`, `testing`, `security-best-practices`, `jwt-security`, `oauth-implementation`, `docker`, `ci-cd-best-practices`, `observability-guidelines`, `git-workflow`.

## 20. System design — "let's system design"
When the user says **"let's system design"** (or asks to design/architect something), **follow `.claude/commands/system-design.md`** — the interactive architect. It runs a Socratic, one-question-at-a-time dialogue, then records decisions as `docs/system-design.md` + `docs/architecture/*` shards + `docs/adr/NNNN-*.md`, updating the hub for cross-service topics. Do not free-hand architecture; use the command.

## 21. Documentation structure

> ### 🚦 DOC PLACEMENT IS BINDING — SERVICE docs are SCOPED · HUB docs are GENERAL (hub [ADR 0004](../vcare-hub/adr/0004-doc-altitude-split.md))
> Decide **altitude before writing any doc.** Getting this wrong (a platform doc in the service) is a recurring, high-severity mistake.
> - **GENERAL / platform → the HUB (`../vcare-hub/architecture/`):** architecture **overview**, **capacity** model, **deployment** topology, **NFR/SLO**, landscape, data-ownership, and any ADR whose consequences cross services. Anything spanning ≥2 services or describing the whole platform.
> - **SCOPED / service → this repo (`docs/`):** ONLY Identity's own internals — its data-model, api, security, sessions-tokens, integration surface, its **service-specific** capacity/operations, module specs, service-local ADRs. **Link UP** to the hub; **never** copy a platform doc down.
> - **The one-line test:** *would another service need this doc to reason about the system?* → **YES = hub · NO = service.**

Per-module dev + review workflow is the backbone; the advanced structure extends it. **Diátaxis is a lens (a `type` label), not a folder tree.**

```
docs/
  INDEX.md            # router — READ FIRST
  service-card.md     # 30-sec summary — synced to the hub (../vcare-hub)
  system-design.md    # focused service architecture (heavy content → architecture/ shards)
  architecture/       # SERVICE-altitude only: overview, data-model, api, security, sessions-tokens,
                      #   integration, capacity (Identity-specific), operations (Identity-specific),
                      #   observability, future. PLATFORM-altitude architecture lives in the hub (rule 7).
  runbook.md          # on-call / how-to
  quickstart.md       # tutorial-lens getting started
  adr/                # numbered, append-only decisions
  <module>/           # brainstorm.md · spec.md · tasks.md · manual-qa.md · reviews/
contracts/
  openapi.yaml        # HTTP contract — SOURCE OF TRUTH (incl. /internal/*)
```

**Doc rules:** (1) **frontmatter mandatory** on every doc (`title, owner, service, status, last_verified, tags, related`, + `module`/`diataxis` where they apply); bump `last_verified` to today when you touch a doc. (2) **Contracts are the source of truth** — `spec.md`/api prose mirror `contracts/openapi.yaml`; the contract wins. (3) **Keep `docs/INDEX.md` current.** (4) **Service card ↔ hub** — update `service-card.md` on any change to domains/data/endpoints; the hub re-syncs it (never hand-copy). (5) **Decisions → ADRs** (append-only). (6) **One doc = one job.** (7) **Doc altitude — platform vs service (binding, hub [ADR 0004](../vcare-hub/adr/0004-doc-altitude-split.md)):** a doc lives by **altitude**, not by who wrote it. **Platform-altitude** docs — anything that spans/compares services or describes the whole system: the platform **architecture overview, capacity model, deployment topology, NFR/SLO targets**, landscape, data-ownership, and cross-service ADRs — live in the **hub** (`../vcare-hub/architecture/`), authored there. **Service-altitude** docs — how **Identity** is built: its own overview/data-model/api/security/sessions-tokens, its **service-specific** capacity (argon2 budget) and operations (its ALB/pooling specifics), service-local ADRs — live **here**, with an **up-link** to the hub for platform context. **Never duplicate** — the service doc links up, it does not copy platform content down.

## 22. The workflow
`/brainstorm → /construct-spec → /develop → /write-tests → /manual-qa → /review-code → /update-docs` (or `/develop-feature-e2e`), plus `/system-design` for architecture. Task status `[ ]→[~]→[x]` in `tasks.md`. Code-review lifecycle: `/review-code` creates findings → `/develop <m> --fix-review` resolves → `/review-code` verifies and **deletes the review file when clean** (absence = clean). `/review-code` fans out parallel dimension reviewers for non-trivial modules (token-smart gate). **Project management is on GitHub Issues, delivery via PR** (prefer a GitHub MCP if connected, else the `gh` CLI; repo `Catalystsw/edu-vcare-identity-api`): open a tracking issue per user story/module at kickoff, build on a `feat/*` branch with issue-referencing Conventional Commits, and finish by opening a PR that `Closes #…` — see the GitHub section of `/develop-feature-e2e`.

## 23. Cross-service context (the hub)
This repo knows only itself. For "who calls us", a Care contract, or platform data-ownership → the **hub** at `../vcare-hub`, start at its `INDEX.md`.

**When to READ the hub** (retrieval escalates cheapest-first): 1. local grep → 2. hub `INDEX.md` → 3. hub content (stop — most answers are here) → 4. **is Care checked out locally** (`../vcare-care-api`)? if yes read its docs on disk; **if unsure, ASK** → 5. GitHub MCP peek → 6. clone only to actually work there. Never clone a service just to read its docs.

**When to WRITE in the hub vs here** (doc-altitude rule, §21 rule 7): write **in the hub** when the doc is **platform-altitude** — it spans/compares services or describes the whole system (platform architecture overview, capacity model, deployment topology, NFR/SLO, landscape, data-ownership, cross-service ADRs). Write **here** when it concerns **only Identity's internals**, and add an up-link to the hub. If a `/system-design` pass produces both, write the platform part in the hub and the service part here — don't pile platform docs into this repo. Synced artifacts (`service-card.md`, `contracts/openapi.yaml`) stay here as source of truth; the hub **re-syncs** them (`cd ../vcare-hub && scripts/sync-from-spoke.sh identity-service ../vcare-identity-api`), never hand-copied.
