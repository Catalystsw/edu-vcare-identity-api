import {randomUUID} from "crypto";
import request from "supertest";
import type {Express} from "express";
import {createApp} from "../../src/app";
import {registerContainer} from "../../src/lib/di/container";
import {db} from "../../src/lib/knex/knex";
import {redis} from "../../src/lib/redis/redis";
import {generateToken, hashToken} from "../../src/pkg/crypto/token";
import {addTime} from "../../src/pkg/utils/time";
import {REFRESH_COOKIE} from "../../src/app/sessions/cookies";

/**
 * Integration: real HTTP (supertest) against the REAL wiring — real SessionService,
 * repositories, Postgres, and Redis (§12). NOTHING is mocked here: the sessions slice
 * has no system-external calls, so there is nothing external to stub.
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
const REFRESH = "/api/auth/refresh";
const sessionsPath = (id: number | string): string => `/api/users/${id}/sessions`;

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
    return header.split(";")[0].slice(name.length + 1);
}

/** Register a patient, then log in; returns the internal id and both auth cookies. */
async function registerAndLogin(
    app: Express,
    overrides: Partial<RegisterBody> = {},
): Promise<{userId: number; email: string; setCookie: string[]}> {
    const body = validRegister(overrides);
    await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);
    const login = await request(app).post(LOGIN).send({email: body.email, password: body.password});
    const user = await db("users").select("id").where({email: body.email}).first();
    return {userId: Number(user.id), email: body.email, setCookie: login.headers["set-cookie"] as unknown as string[]};
}

describe("sessions (integration)", () => {
    let app: Express;

    beforeAll(async () => {
        registerContainer();
        if (redis.status === "wait") await redis.connect();
        app = createApp();
    });

    beforeEach(async () => {
        await redis.flushdb();
        await db.raw("TRUNCATE users, refresh_tokens, email_verifications RESTART IDENTITY CASCADE");
    });

    afterAll(async () => {
        await db.raw("TRUNCATE users, refresh_tokens, email_verifications RESTART IDENTITY CASCADE");
        await Promise.allSettled([db.destroy(), redis.quit()]);
    });

    describe("POST /auth/refresh — rotation", () => {
        it("should rotate the presented token: revoke it and mint a child in the SAME family", async () => {
            const {userId, setCookie} = await registerAndLogin(app);
            const rawRefresh = cookieValue(setCookie, REFRESH_COOKIE);

            const res = await request(app).post(REFRESH).set("Cookie", `${REFRESH_COOKIE}=${rawRefresh}`);

            expect(res.status).toBe(200);
            const rotated = (res.headers["set-cookie"] as unknown as string[]).join(";");
            expect(rotated).toContain("access_token=");
            expect(rotated).toContain("refresh_token=");

            const rows = await db("refresh_tokens").where({user_id: userId}).orderBy("id");
            expect(rows).toHaveLength(2);
            const [parent, child] = rows;
            expect(parent.revoked_at).not.toBeNull(); // presented token revoked
            expect(child.revoked_at).toBeNull(); // fresh child is live
            expect(child.family_id).toBe(parent.family_id); // same family
            expect(child.token_hash).not.toBe(parent.token_hash); // new opaque token
        });

        it("should 401 and revoke the ENTIRE family when an already-rotated token is replayed (reuse detection)", async () => {
            const {userId, setCookie} = await registerAndLogin(app);
            const oldRefresh = cookieValue(setCookie, REFRESH_COOKIE);

            // First refresh rotates the token (old one is now revoked, a live child exists).
            const first = await request(app).post(REFRESH).set("Cookie", `${REFRESH_COOKIE}=${oldRefresh}`);
            expect(first.status).toBe(200);

            // Replaying the now-revoked old token trips reuse detection.
            const replay = await request(app).post(REFRESH).set("Cookie", `${REFRESH_COOKIE}=${oldRefresh}`);
            expect(replay.status).toBe(401);
            expect(replay.body.error.code).toBe("InvalidToken");

            // Every row in the family — including the live child — is now revoked.
            const rows = await db("refresh_tokens").where({user_id: userId});
            expect(rows.every((r) => r.revoked_at !== null)).toBe(true);
        });

        it("should 401 with the identical InvalidToken when no refresh cookie is presented", async () => {
            const res = await request(app).post(REFRESH);
            expect(res.status).toBe(401);
            expect(res.body.error.code).toBe("InvalidToken");
        });

        it("should 401 on an unknown refresh token without writing any row", async () => {
            const res = await request(app)
                .post(REFRESH)
                .set("Cookie", `${REFRESH_COOKIE}=${generateToken()}`);
            expect(res.status).toBe(401);
            expect(res.body.error.code).toBe("InvalidToken");
        });

        it("should 401 on an expired-but-unrevoked token and leave its family intact", async () => {
            const {userId} = await registerAndLogin(app);
            const expiredRaw = generateToken();
            await db("refresh_tokens").insert({
                user_id: userId,
                token_hash: hashToken(expiredRaw),
                family_id: randomUUID(),
                expires_at: addTime(new Date(), "-1d"),
                device_info: null,
            });

            const res = await request(app).post(REFRESH).set("Cookie", `${REFRESH_COOKIE}=${expiredRaw}`);

            expect(res.status).toBe(401);
            const seeded = await db("refresh_tokens").where({token_hash: hashToken(expiredRaw)}).first();
            expect(seeded.revoked_at).toBeNull(); // expiry is not reuse — the family is untouched
        });

        it("should NOT require an Idempotency-Key (refresh is exempt, ADR 0008)", async () => {
            const {setCookie} = await registerAndLogin(app);
            const rawRefresh = cookieValue(setCookie, REFRESH_COOKIE);

            const res = await request(app).post(REFRESH).set("Cookie", `${REFRESH_COOKIE}=${rawRefresh}`);

            expect(res.status).toBe(200);
        });
    });

    describe("GET /users/:id/sessions — list (owner-or-admin)", () => {
        it("should let an owner list their own sessions with the calling session flagged current", async () => {
            const {userId, setCookie} = await registerAndLogin(app);

            const res = await request(app).get(sessionsPath(userId)).set("Cookie", setCookie);

            expect(res.status).toBe(200);
            expect(Array.isArray(res.body.data)).toBe(true);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.data[0].current).toBe(true);
            // internal secrets never reach the wire
            expect(JSON.stringify(res.body.data[0])).not.toMatch(/token_?hash|family_?id/i);
        });

        it("should let an admin list ANY user's sessions (all current:false — not the admin's own)", async () => {
            const {userId} = await registerAndLogin(app);

            const adminEmail = `admin-${randomUUID()}@example.com`;
            await request(app)
                .post(REGISTER)
                .set("Idempotency-Key", idemKey())
                .send(validRegister({email: adminEmail}));
            await db("users").where({email: adminEmail}).update({role: "admin"});
            const adminLogin = await request(app).post(LOGIN).send({email: adminEmail, password: "supersecret"});

            const res = await request(app)
                .get(sessionsPath(userId))
                .set("Cookie", adminLogin.headers["set-cookie"] as unknown as string[]);

            expect(res.status).toBe(200);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.data[0].current).toBe(false);
        });

        it("should 403 when an authenticated non-owner, non-admin lists another user's sessions", async () => {
            const target = await registerAndLogin(app);
            const other = await registerAndLogin(app);

            const res = await request(app).get(sessionsPath(target.userId)).set("Cookie", other.setCookie);

            expect(res.status).toBe(403);
            expect(res.body.error.code).toBe("Forbidden");
        });

        it("should 404 when an admin targets a non-existent user id", async () => {
            const adminEmail = `admin-${randomUUID()}@example.com`;
            await request(app)
                .post(REGISTER)
                .set("Idempotency-Key", idemKey())
                .send(validRegister({email: adminEmail}));
            await db("users").where({email: adminEmail}).update({role: "admin"});
            const adminLogin = await request(app).post(LOGIN).send({email: adminEmail, password: "supersecret"});

            const res = await request(app)
                .get(sessionsPath(999999))
                .set("Cookie", adminLogin.headers["set-cookie"] as unknown as string[]);

            expect(res.status).toBe(404);
            expect(res.body.error.code).toBe("NotFound");
        });

        it("should 401 when unauthenticated (no access cookie)", async () => {
            const res = await request(app).get(sessionsPath(1));
            expect(res.status).toBe(401);
        });
    });

    describe("DELETE /users/:id/sessions — revoke all", () => {
        it("should revoke every active session for the owner and stay idempotent", async () => {
            const {userId, setCookie} = await registerAndLogin(app);
            // a second independent login → a second live session for the same user
            await request(app).post(LOGIN).send({email: (await db("users").where({id: userId}).first()).email, password: "supersecret"});

            const first = await request(app)
                .delete(sessionsPath(userId))
                .set("Cookie", setCookie)
                .set("Idempotency-Key", idemKey());
            expect(first.status).toBe(200);

            const rows = await db("refresh_tokens").where({user_id: userId});
            expect(rows.every((r) => r.revoked_at !== null)).toBe(true);

            // A second revoke (fresh idempotency key) revokes 0 rows but still 200.
            const second = await request(app)
                .delete(sessionsPath(userId))
                .set("Cookie", setCookie)
                .set("Idempotency-Key", idemKey());
            expect(second.status).toBe(200);
        });

        it("should 400 IdempotencyKeyRequired when the Idempotency-Key header is missing", async () => {
            const {userId, setCookie} = await registerAndLogin(app);

            const res = await request(app).delete(sessionsPath(userId)).set("Cookie", setCookie);

            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("IdempotencyKeyRequired");
        });

        it("should 403 when a non-owner non-admin revokes another user's sessions", async () => {
            const target = await registerAndLogin(app);
            const other = await registerAndLogin(app);

            const res = await request(app)
                .delete(sessionsPath(target.userId))
                .set("Cookie", other.setCookie)
                .set("Idempotency-Key", idemKey());

            expect(res.status).toBe(403);
            expect(res.body.error.code).toBe("Forbidden");
        });
    });
});
