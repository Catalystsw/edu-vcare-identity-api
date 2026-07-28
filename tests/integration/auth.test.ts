import {randomUUID} from "crypto";
import request from "supertest";
import type {Express} from "express";
import {createApp} from "../../src/app";
import {registerContainer} from "../../src/lib/di/container";
import {db} from "../../src/lib/knex/knex";
import {redis} from "../../src/lib/redis/redis";

/**
 * Integration: real HTTP (supertest) against the REAL wiring — real AuthService,
 * repositories, Postgres, and Redis (§12). NOTHING is mocked here: this slice has
 * no system-external calls (verification email is out of scope — the seam only
 * writes an `email_verifications` row), so there is nothing external to stub.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * REQUIRES LIVE INFRA — these tests do NOT run without Postgres + Redis:
 *     docker compose up -d postgres redis && npm run migrate
 *     npm run test:integration
 * ────────────────────────────────────────────────────────────────────────────
 *
 * State is seeded/cleaned via real DB calls and truncated per test; Redis is
 * flushed per test so rate-limit and idempotency counters never leak between
 * cases (register is capped at 5/hour per IP — §9.4).
 */

const REGISTER = "/api/auth/register";
const LOGIN = "/api/auth/login";
const ME = "/api/auth/me";
const LOGOUT = "/api/auth/logout";

interface RegisterBody {
    email: string;
    password: string;
    fullName: string;
    role: string;
    timezone: string;
    locale: string;
    phone?: string;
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

/** Fresh Idempotency-Key per state-changing request (§10). */
function idemKey(): string {
    return randomUUID();
}

describe("auth (integration)", () => {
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

    describe("POST /auth/register", () => {
        it("should create a pending account (no cookies, no hash) and issue a verification token atomically", async () => {
            const body = validRegister();
            const res = await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);

            expect(res.status).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.status).toBe("pending");
            expect(res.body.data.emailVerifiedAt).toBeNull();
            expect(res.body.data.email).toBe(body.email);
            expect(res.body.data).not.toHaveProperty("passwordHash");
            expect(res.headers["set-cookie"]).toBeUndefined();

            // Same-transaction seam wrote the verification row for the new user (rule 2).
            const user = await db("users").select("id").where({email: body.email}).first();
            const verifications = await db("email_verifications").where({user_id: user.id});
            expect(verifications).toHaveLength(1);
        });

        it("should reject a duplicate live email with 409 EmailInUse", async () => {
            const body = validRegister();
            await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);

            const res = await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);

            expect(res.status).toBe(409);
            expect(res.body.error.code).toBe("EmailInUse");
        });

        it("should reject role=admin with 400 ValidationError and create no user (rule 13)", async () => {
            const body = validRegister({role: "admin"});
            const res = await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);

            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
            const count = await db("users").where({email: body.email}).count<{count: string}[]>("* as count");
            expect(Number(count[0].count)).toBe(0);
        });

        it("should reject a register with no Idempotency-Key header with 400 IdempotencyKeyRequired", async () => {
            const res = await request(app).post(REGISTER).send(validRegister());

            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("IdempotencyKeyRequired");
        });
    });

    describe("session lifecycle", () => {
        it("should register → login → read me → patch me → logout end-to-end", async () => {
            const body = validRegister();
            const agent = request.agent(app);

            const registered = await agent.post(REGISTER).set("Idempotency-Key", idemKey()).send(body);
            expect(registered.status).toBe(201);

            const login = await agent
                .post(LOGIN)
                .set("Idempotency-Key", idemKey())
                .send({email: body.email, password: body.password});
            expect(login.status).toBe(200);
            const setCookies = (login.headers["set-cookie"] as unknown as string[]).join(";");
            expect(setCookies).toContain("access_token=");
            expect(setCookies).toContain("refresh_token=");

            // Exactly one hashed refresh token exists — the raw token is never stored (rule 7).
            const user = await db("users").select("id").where({email: body.email}).first();
            const sessions = await db("refresh_tokens").where({user_id: user.id});
            expect(sessions).toHaveLength(1);
            expect(sessions[0].token_hash).toBeTruthy();

            const me = await agent.get(ME);
            expect(me.status).toBe(200);
            expect(me.body.data.email).toBe(body.email);

            const patch = await agent.patch(ME).set("Idempotency-Key", idemKey()).send({fullName: "Renamed User"});
            expect(patch.status).toBe(200);
            expect(patch.body.data.fullName).toBe("Renamed User");
            expect(new Date(patch.body.data.updatedAt).getTime()).toBeGreaterThanOrEqual(
                new Date(patch.body.data.createdAt).getTime(),
            );

            const logout = await agent.post(LOGOUT).set("Idempotency-Key", idemKey()).send();
            expect(logout.status).toBe(200);
            const cleared = (logout.headers["set-cookie"] as unknown as string[]).join(";");
            expect(cleared).toContain("access_token=;");
            expect(cleared).toContain("refresh_token=;");

            // The current session's refresh token is now revoked (rule 8).
            const after = await db("refresh_tokens").where({user_id: user.id}).first();
            expect(after.revoked_at).not.toBeNull();
        });

        it("should revoke ONLY the current session on logout, leaving other sessions live (rule 8)", async () => {
            const body = validRegister();
            await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);

            // Two independent sessions (two logins → two refresh tokens).
            const first = request.agent(app);
            const second = request.agent(app);
            await first.post(LOGIN).set("Idempotency-Key", idemKey()).send({email: body.email, password: body.password});
            await second.post(LOGIN).set("Idempotency-Key", idemKey()).send({email: body.email, password: body.password});

            await first.post(LOGOUT).set("Idempotency-Key", idemKey()).send();

            const user = await db("users").select("id").where({email: body.email}).first();
            const rows = await db("refresh_tokens").where({user_id: user.id}).orderBy("id");
            expect(rows).toHaveLength(2);
            const revoked = rows.filter((r) => r.revoked_at !== null);
            const live = rows.filter((r) => r.revoked_at === null);
            expect(revoked).toHaveLength(1);
            expect(live).toHaveLength(1);
        });
    });

    describe("login idempotency exemption + email normalization", () => {
        it("should NOT require an Idempotency-Key on login (login is exempt — it mints a fresh session)", async () => {
            const body = validRegister();
            await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);

            // No Idempotency-Key header → still 200 (login is not behind idempotency).
            const res = await request(app).post(LOGIN).send({email: body.email, password: body.password});

            expect(res.status).toBe(200);
            const cookies = (res.headers["set-cookie"] as unknown as string[]).join(";");
            expect(cookies).toContain("access_token=");
            expect(cookies).toContain("refresh_token=");
        });

        it("should mint a NEW session on every login (no cached replay), so cookies always issue", async () => {
            const body = validRegister();
            await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);

            const first = await request(app).post(LOGIN).send({email: body.email, password: body.password});
            const second = await request(app).post(LOGIN).send({email: body.email, password: body.password});

            expect(first.status).toBe(200);
            expect(second.status).toBe(200);
            expect((second.headers["set-cookie"] as unknown as string[]).join(";")).toContain("refresh_token=");

            // Two logins → two distinct refresh-token rows (fresh family each time).
            const user = await db("users").select("id").where({email: body.email}).first();
            const sessions = await db("refresh_tokens").where({user_id: user.id});
            expect(sessions).toHaveLength(2);
        });

        it("should log in case-insensitively when the email case differs from registration", async () => {
            const body = validRegister({email: `Case-${randomUUID()}@Example.COM`});
            await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);

            const res = await request(app)
                .post(LOGIN)
                .send({email: body.email.toLowerCase(), password: body.password});

            expect(res.status).toBe(200);
            const cookies = (res.headers["set-cookie"] as unknown as string[]).join(";");
            expect(cookies).toContain("access_token=");
        });
    });

    describe("POST /auth/login failures", () => {
        it("should reject a wrong password with a generic 401 InvalidCredentials", async () => {
            const body = validRegister();
            await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);

            const res = await request(app)
                .post(LOGIN)
                .set("Idempotency-Key", idemKey())
                .send({email: body.email, password: "wrongpassword"});

            expect(res.status).toBe(401);
            expect(res.body.error.code).toBe("InvalidCredentials");
        });

        it("should reject an unknown email with the identical generic 401 (non-enumeration, rule 5)", async () => {
            const res = await request(app)
                .post(LOGIN)
                .set("Idempotency-Key", idemKey())
                .send({email: `ghost-${randomUUID()}@example.com`, password: "supersecret"});

            expect(res.status).toBe(401);
            expect(res.body.error.code).toBe("InvalidCredentials");
        });

        it("should block a suspended account with 401 and write NO session (rule 12)", async () => {
            const body = validRegister();
            await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);
            await db("users").where({email: body.email}).update({status: "suspended"});

            const res = await request(app)
                .post(LOGIN)
                .set("Idempotency-Key", idemKey())
                .send({email: body.email, password: body.password});

            expect(res.status).toBe(401);
            expect(res.body.error.code).toBe("InvalidCredentials");
            const user = await db("users").select("id").where({email: body.email}).first();
            const sessions = await db("refresh_tokens").where({user_id: user.id});
            expect(sessions).toHaveLength(0);
        });
    });

    describe("auth boundaries", () => {
        it("should reject an unauthenticated GET /auth/me with 401", async () => {
            const res = await request(app).get(ME);
            expect(res.status).toBe(401);
            expect(res.body.success).toBe(false);
        });
    });
});
