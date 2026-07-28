import {randomUUID} from "crypto";
import request from "supertest";
import type {Express} from "express";
import {createApp} from "../../src/app";
import {registerContainer} from "../../src/lib/di/container";
import {db} from "../../src/lib/knex/knex";
import {redis} from "../../src/lib/redis/redis";
import {env} from "../../src/lib/config/env";
import {issueServiceToken} from "../../src/lib/service-auth/service-token";
import {InternalScope} from "../../src/app/internal/enums";
import {ACCESS_COOKIE} from "../../src/lib/auth/authenticate";

/**
 * Integration: real HTTP (supertest) against the REAL wiring — real ServiceTokenService,
 * InternalUsersService, UserStatusService, SessionService, repositories, Postgres, and
 * Redis (§12). NOTHING is mocked: the internal slice has no system-external calls. Covers
 * rules 1,2,3,7,12 e2e (token exchange → hydrate → suspend).
 *
 * ────────────────────────────────────────────────────────────────────────────
 * REQUIRES LIVE INFRA — these tests do NOT run without Postgres + Redis:
 *     docker compose up -d postgres redis && npm run migrate
 *     npm run test:integration
 * ────────────────────────────────────────────────────────────────────────────
 *
 * State is seeded/cleaned via real DB calls and truncated per test; Redis is flushed
 * per test so idempotency keys never leak between cases.
 */

const REGISTER = "/api/auth/register";
const LOGIN = "/api/auth/login";
const TOKEN = "/api/internal/auth/token";
const usersPath = "/api/internal/users";
const statusPath = (id: number | string): string => `/api/internal/users/${id}/status`;

interface RegisterBody {
    email: string;
    password: string;
    fullName: string;
    role: string;
    timezone: string;
    locale: string;
}

function validRegister(overrides: Partial<RegisterBody> = {}): RegisterBody {
    return {
        email: `user-${randomUUID()}@example.com`,
        password: "supersecret",
        fullName: "Integration User",
        role: "patient",
        timezone: "UTC",
        locale: "en",
        ...overrides,
    };
}

function idemKey(): string {
    return randomUUID();
}

/** Pull a single cookie's raw value out of a Set-Cookie header array. */
function cookieValue(setCookie: string[] | undefined, name: string): string {
    if (!setCookie) return "";
    const header = setCookie.find((c) => c.startsWith(`${name}=`));
    if (!header) return "";
    return header.split(";")[0].split("=").slice(1).join("=");
}

/** Register then log in; returns the internal id + the raw user access-token JWT. */
async function makeUser(
    app: Express,
    overrides: Partial<RegisterBody> = {},
): Promise<{userId: number; email: string; accessToken: string}> {
    const body = validRegister(overrides);
    await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);
    const login = await request(app).post(LOGIN).send({email: body.email, password: body.password});
    const setCookie = login.headers["set-cookie"] as unknown as string[];
    const row = await db("users").select("id").where({email: body.email}).first();
    return {userId: Number(row.id), email: body.email, accessToken: cookieValue(setCookie, ACCESS_COOKIE)};
}

/** Exchange valid client credentials for a service token (both scopes). */
async function serviceToken(app: Express): Promise<string> {
    const res = await request(app).post(TOKEN).send({
        grant_type: "client_credentials",
        client_id: env.serviceAuth.clientId,
        client_secret: env.serviceAuth.clientSecret,
    });
    return res.body.access_token as string;
}

describe("internal (integration)", () => {
    let app: Express;

    beforeAll(async () => {
        registerContainer();
        if (redis.status === "wait") await redis.connect();
        app = createApp();
    });

    beforeEach(async () => {
        await redis.flushdb();
        await db.raw("TRUNCATE users, refresh_tokens, email_verifications, user_status_events RESTART IDENTITY CASCADE");
    });

    afterAll(async () => {
        await db.raw("TRUNCATE users, refresh_tokens, email_verifications, user_status_events RESTART IDENTITY CASCADE");
        await Promise.allSettled([db.destroy(), redis.quit()]);
    });

    describe("POST /internal/auth/token — client-credentials exchange", () => {
        it("mints an un-enveloped OAuth2 token with both scopes for valid credentials", async () => {
            const res = await request(app).post(TOKEN).send({
                grant_type: "client_credentials",
                client_id: env.serviceAuth.clientId,
                client_secret: env.serviceAuth.clientSecret,
            });
            expect(res.status).toBe(200);
            // un-enveloped OAuth2 shape (no { success, data } wrapper) — spec §9 note 1
            expect(res.body).toHaveProperty("access_token");
            expect(res.body.token_type).toBe("Bearer");
            expect(res.body.expires_in).toBe(300);
            expect(res.body.scope).toBe(`${InternalScope.UsersRead} ${InternalScope.UsersWrite}`);
            expect(res.body.success).toBeUndefined();
        });

        it("401 InvalidServiceCredentials on a wrong secret (generic)", async () => {
            const res = await request(app).post(TOKEN).send({
                grant_type: "client_credentials",
                client_id: env.serviceAuth.clientId,
                client_secret: "wrong-secret",
            });
            expect(res.status).toBe(401);
            expect(res.body.error.code).toBe("InvalidServiceCredentials");
        });

        it("400 ValidationError on an unsupported grant_type", async () => {
            const res = await request(app).post(TOKEN).send({
                grant_type: "password",
                client_id: env.serviceAuth.clientId,
                client_secret: env.serviceAuth.clientSecret,
            });
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
        });
    });

    describe("GET /internal/users — batch hydrate (service token + read scope)", () => {
        it("401 ServiceUnauthorized without a token", async () => {
            const res = await request(app).get(`${usersPath}?ids=1`);
            expect(res.status).toBe(401);
            expect(res.body.error.code).toBe("ServiceUnauthorized");
        });

        it("401 ServiceUnauthorized when a USER token is presented (rule 1)", async () => {
            const user = await makeUser(app);
            const res = await request(app)
                .get(`${usersPath}?ids=${user.userId}`)
                .set("Authorization", `Bearer ${user.accessToken}`);
            expect(res.status).toBe(401);
            expect(res.body.error.code).toBe("ServiceUnauthorized");
        });

        it("403 ServiceForbidden for a write-only token hitting the read route (rule 3)", async () => {
            const writeOnly = issueServiceToken(env.serviceAuth.clientId, [InternalScope.UsersWrite]).token;
            const res = await request(app).get(`${usersPath}?ids=1`).set("Authorization", `Bearer ${writeOnly}`);
            expect(res.status).toBe(403);
            expect(res.body.error.code).toBe("ServiceForbidden");
        });

        it("batch-hydrates the seeded users in one response, no password hash", async () => {
            const a = await makeUser(app);
            const b = await makeUser(app);
            const token = await serviceToken(app);

            const res = await request(app)
                .get(`${usersPath}?ids=${a.userId},${b.userId}`)
                .set("Authorization", `Bearer ${token}`);

            expect(res.status).toBe(200);
            expect(res.body.success).toBe(true);
            const ids = (res.body.data as {id: number}[]).map((u) => u.id).sort();
            expect(ids).toEqual([a.userId, b.userId].sort());
            expect(JSON.stringify(res.body.data)).not.toMatch(/password_?hash|argon2/i);
        });

        it("returns only live users; a missing id is simply absent (degrade-tolerant, rule 9)", async () => {
            const a = await makeUser(app);
            const token = await serviceToken(app);

            const res = await request(app)
                .get(`${usersPath}?ids=${a.userId},999999`)
                .set("Authorization", `Bearer ${token}`);

            expect(res.status).toBe(200);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.data[0].id).toBe(a.userId);
        });

        it("400 ValidationError on a non-numeric ids value (rule 7)", async () => {
            const token = await serviceToken(app);
            const res = await request(app).get(`${usersPath}?ids=1,a,3`).set("Authorization", `Bearer ${token}`);
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
        });

        it("400 ValidationError on more than 100 ids (rule 7)", async () => {
            const token = await serviceToken(app);
            const tooMany = Array.from({length: 101}, (_, i) => i + 1).join(",");
            const res = await request(app).get(`${usersPath}?ids=${tooMany}`).set("Authorization", `Bearer ${token}`);
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
        });
    });

    describe("PATCH /internal/users/:id/status — status change (service token + write scope)", () => {
        it("401 when a USER token is presented (rule 1)", async () => {
            const target = await makeUser(app);
            const res = await request(app)
                .patch(statusPath(target.userId))
                .set("Authorization", `Bearer ${target.accessToken}`)
                .set("Idempotency-Key", idemKey())
                .send({status: "suspended"});
            expect(res.status).toBe(401);
            expect(res.body.error.code).toBe("ServiceUnauthorized");
        });

        it("403 ServiceForbidden for a read-only token hitting the write route (rule 3)", async () => {
            const target = await makeUser(app);
            const readOnly = issueServiceToken(env.serviceAuth.clientId, [InternalScope.UsersRead]).token;
            const res = await request(app)
                .patch(statusPath(target.userId))
                .set("Authorization", `Bearer ${readOnly}`)
                .set("Idempotency-Key", idemKey())
                .send({status: "suspended"});
            expect(res.status).toBe(403);
            expect(res.body.error.code).toBe("ServiceForbidden");
        });

        it("400 IdempotencyKeyRequired when the header is missing", async () => {
            const target = await makeUser(app);
            const token = await serviceToken(app);
            const res = await request(app)
                .patch(statusPath(target.userId))
                .set("Authorization", `Bearer ${token}`)
                .send({status: "suspended"});
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("IdempotencyKeyRequired");
        });

        it("Case 1: activates a pending doctor without touching sessions", async () => {
            const target = await makeUser(app, {role: "doctor"}); // registers pending
            const token = await serviceToken(app);

            const res = await request(app)
                .patch(statusPath(target.userId))
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", idemKey())
                .send({status: "active", reason: "license verified"});

            expect(res.status).toBe(200);
            expect(res.body.data.status).toBe("active");

            // one audit row, server-resolved actor/source (care-service / internal)
            const events = await db("user_status_events").where({user_id: target.userId});
            expect(events).toHaveLength(1);
            expect(events[0].actor).toBe("care-service");
            expect(events[0].source).toBe("internal");
        });

        it("Case 3: suspends a target and revokes ALL its sessions in one shot (rule 12)", async () => {
            const target = await makeUser(app); // active, with 1 live refresh token
            const token = await serviceToken(app);

            const res = await request(app)
                .patch(statusPath(target.userId))
                .set("Authorization", `Bearer ${token}`)
                .set("Idempotency-Key", idemKey())
                .send({status: "suspended", reason: "policy breach"});

            expect(res.status).toBe(200);
            expect(res.body.data.status).toBe("suspended");

            const updated = await db("users").where({id: target.userId}).first();
            expect(updated.status).toBe("suspended");

            // ALL of the target's refresh tokens are revoked (must-not-degrade)
            const tokens = await db("refresh_tokens").where({user_id: target.userId});
            expect(tokens.length).toBeGreaterThan(0);
            expect(tokens.every((t) => t.revoked_at !== null)).toBe(true);

            const events = await db("user_status_events").where({user_id: target.userId});
            expect(events).toHaveLength(1);
            expect(events[0].to_status).toBe("suspended");
            expect(events[0].source).toBe("internal");
        });

        it("ignores a forged X-User-Id header — the target is the path id (§14)", async () => {
            const target = await makeUser(app);
            const bystander = await makeUser(app);
            const token = await serviceToken(app);

            const res = await request(app)
                .patch(statusPath(target.userId))
                .set("Authorization", `Bearer ${token}`)
                .set("X-User-Id", String(bystander.userId))
                .set("Idempotency-Key", idemKey())
                .send({status: "suspended"});

            expect(res.status).toBe(200);
            // only the PATH target changed; the bystander named in X-User-Id is untouched
            const targetRow = await db("users").where({id: target.userId}).first();
            const bystanderRow = await db("users").where({id: bystander.userId}).first();
            expect(targetRow.status).toBe("suspended");
            expect(bystanderRow.status).not.toBe("suspended");
        });
    });
});
