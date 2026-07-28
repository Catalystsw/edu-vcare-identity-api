import {randomUUID} from "crypto";
import request from "supertest";
import type {Express} from "express";
import {createApp} from "../../src/app";
import {registerContainer} from "../../src/lib/di/container";
import {db} from "../../src/lib/knex/knex";
import {redis} from "../../src/lib/redis/redis";
import {REFRESH_COOKIE} from "../../src/app/sessions/cookies";
import {sendPasswordResetEmail} from "../../src/app/password-management/notification/password-reset-email.notifier";

/**
 * Integration: real HTTP (supertest) against the REAL wiring — real
 * PasswordManagementService, PasswordService (argon2), repositories, the `auth`
 * reader/writer seams, the SessionService, Postgres, and Redis (§12). The ONLY mock is
 * the password-reset-email notifier: it is the one genuinely system-external boundary
 * (email delivery, §18), and mocking it is also the only way to observe the RAW single-use
 * reset token — the API never returns or stores it in the clear, so a test can only drive
 * `reset-password` by capturing what would have been emailed. Nothing else is mocked.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * REQUIRES LIVE INFRA — these tests do NOT run without Postgres + Redis:
 *     docker compose up -d postgres redis && npm run migrate
 *     npm run test:integration
 * ────────────────────────────────────────────────────────────────────────────
 *
 * State is seeded/cleaned via real DB calls and truncated per test; Redis is flushed per
 * test so rate-limit (forgot 5/hr per IP+email, reset 10/hr per IP) and idempotency
 * counters never leak between cases.
 */

// The notifier is the sole system-external seam — mock ONLY this (§12). It also lets us
// capture the raw token that `reset-password` needs (never exposed by the API otherwise).
jest.mock("../../src/app/password-management/notification/password-reset-email.notifier", () => ({
    __esModule: true,
    sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined),
}));

const mockedNotifier = sendPasswordResetEmail as jest.MockedFunction<typeof sendPasswordResetEmail>;

const REGISTER = "/api/auth/register";
const LOGIN = "/api/auth/login";
const REFRESH = "/api/auth/refresh";
const FORGOT = "/api/auth/forgot-password";
const RESET = "/api/auth/reset-password";
const CHANGE = "/api/auth/change-password";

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
        email: `pw-${randomUUID()}@example.com`,
        password: "supersecret",
        fullName: "Password User",
        role: "patient",
        timezone: "UTC",
        locale: "en",
        ...overrides,
    };
}

/** Fresh Idempotency-Key per state-changing request (§10) so retries are not cached. */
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

/** The raw token handed to the (mocked) notifier on the most recent forgot. */
function lastEmailedToken(): string {
    const {calls} = mockedNotifier.mock;
    return calls[calls.length - 1][1];
}

async function registerUser(app: Express, overrides: Partial<RegisterBody> = {}): Promise<RegisterBody> {
    const body = validRegister(overrides);
    await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);
    return body;
}

/** Log in and return the internal id + Set-Cookie array (access + refresh cookies). */
async function login(
    app: Express,
    email: string,
    password: string,
): Promise<{userId: number; setCookie: string[]}> {
    const res = await request(app).post(LOGIN).send({email, password});
    const user = await db("users").select("id").where({email}).first();
    return {userId: Number(user.id), setCookie: res.headers["set-cookie"] as unknown as string[]};
}

/** Forgot-password for an email and return the raw reset token via the mocked notifier. */
async function forgotAndGetToken(app: Express, email: string): Promise<string> {
    await request(app).post(FORGOT).set("Idempotency-Key", idemKey()).send({email});
    return lastEmailedToken();
}

describe("password-management (integration)", () => {
    let app: Express;

    beforeAll(async () => {
        registerContainer();
        if (redis.status === "wait") await redis.connect();
        app = createApp();
    });

    beforeEach(async () => {
        await redis.flushdb();
        await db.raw("TRUNCATE users, refresh_tokens, email_verifications, password_resets RESTART IDENTITY CASCADE");
        mockedNotifier.mockClear();
        mockedNotifier.mockResolvedValue(undefined);
    });

    afterAll(async () => {
        await db.raw("TRUNCATE users, refresh_tokens, email_verifications, password_resets RESTART IDENTITY CASCADE");
        await Promise.allSettled([db.destroy(), redis.quit()]);
    });

    describe("POST /auth/forgot-password", () => {
        it("should issue a single outstanding reset token for a live account and hand the raw token to the notifier", async () => {
            const {email} = await registerUser(app);

            const res = await request(app).post(FORGOT).set("Idempotency-Key", idemKey()).send({email});

            expect(res.status).toBe(200);
            expect(res.body.data.message).toBe("ok");
            expect(mockedNotifier).toHaveBeenCalledTimes(1);

            const user = await db("users").select("id").where({email}).first();
            const rows = await db("password_resets").where({user_id: user.id}).whereNull("used_at");
            expect(rows).toHaveLength(1);
            // Only the SHA-256 hash is stored — never the raw token handed to the notifier.
            expect(rows[0].token).not.toBe(lastEmailedToken());
        });

        it("should return an identical 200 for an unknown email and issue no token (no enumeration, rule 7)", async () => {
            const res = await request(app)
                .post(FORGOT)
                .set("Idempotency-Key", idemKey())
                .send({email: `ghost-${randomUUID()}@example.com`});

            expect(res.status).toBe(200);
            expect(res.body.data.message).toBe("ok");
            expect(mockedNotifier).not.toHaveBeenCalled();
        });

        it("should invalidate the prior token so only the freshly-issued one resets (rule 8)", async () => {
            const {email} = await registerUser(app);

            const oldToken = await forgotAndGetToken(app, email);
            const newToken = await forgotAndGetToken(app, email);
            expect(newToken).not.toBe(oldToken);

            const user = await db("users").select("id").where({email}).first();
            const outstanding = await db("password_resets").where({user_id: user.id}).whereNull("used_at");
            expect(outstanding).toHaveLength(1);

            // The pre-forgot token is dead → 410; the fresh one resets → 200.
            const stale = await request(app).post(RESET).set("Idempotency-Key", idemKey()).send({token: oldToken, password: "brand-new-pw"});
            expect(stale.status).toBe(410);
            const fresh = await request(app).post(RESET).set("Idempotency-Key", idemKey()).send({token: newToken, password: "brand-new-pw"});
            expect(fresh.status).toBe(200);
        });

        it("should reject a malformed email with 400 ValidationError", async () => {
            const res = await request(app).post(FORGOT).set("Idempotency-Key", idemKey()).send({email: "not-an-email"});

            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
        });

        it("should reject a missing Idempotency-Key with 400 IdempotencyKeyRequired", async () => {
            const res = await request(app).post(FORGOT).send({email: `x-${randomUUID()}@example.com`});

            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("IdempotencyKeyRequired");
        });
    });

    describe("POST /auth/reset-password", () => {
        it("should reset the password and revoke ALL sessions; the new password logs in, the old does not (rule 3)", async () => {
            const {email, password} = await registerUser(app);
            const {userId} = await login(app, email, password);
            // A second independent login → a second live session for the same user.
            await login(app, email, password);
            const before = await db("refresh_tokens").where({user_id: userId});
            expect(before.length).toBeGreaterThanOrEqual(2);

            const token = await forgotAndGetToken(app, email);
            const res = await request(app).post(RESET).set("Idempotency-Key", idemKey()).send({token, password: "brand-new-pw"});
            expect(res.status).toBe(200);

            // Every refresh token is revoked — all sessions die (ADR 0002).
            const after = await db("refresh_tokens").where({user_id: userId});
            expect(after.every((r) => r.revoked_at !== null)).toBe(true);

            // Old password no longer works; the new one does.
            const oldLogin = await request(app).post(LOGIN).send({email, password});
            expect(oldLogin.status).toBe(401);
            const newLogin = await request(app).post(LOGIN).send({email, password: "brand-new-pw"});
            expect(newLogin.status).toBe(200);
        });

        it("should be single-use → 200 the first time, 410 TokenExpiredOrUsed the second (rule 1)", async () => {
            const {email} = await registerUser(app);
            const token = await forgotAndGetToken(app, email);

            const first = await request(app).post(RESET).set("Idempotency-Key", idemKey()).send({token, password: "brand-new-pw"});
            expect(first.status).toBe(200);

            // A DIFFERENT idempotency key so the request actually re-executes (not a cached replay).
            const second = await request(app).post(RESET).set("Idempotency-Key", idemKey()).send({token, password: "another-new-pw"});
            expect(second.status).toBe(410);
            expect(second.body.error.code).toBe("TokenExpiredOrUsed");
        });

        it("should reject an expired token with 410 and leave the password unchanged (rule 2)", async () => {
            const {email, password} = await registerUser(app);
            const token = await forgotAndGetToken(app, email);
            // Force the outstanding token to be expired.
            const user = await db("users").select("id").where({email}).first();
            await db("password_resets").where({user_id: user.id}).update({expires_at: db.raw("NOW() - INTERVAL '1 hour'")});

            const res = await request(app).post(RESET).set("Idempotency-Key", idemKey()).send({token, password: "brand-new-pw"});
            expect(res.status).toBe(410);
            expect(res.body.error.code).toBe("TokenExpiredOrUsed");

            // The original password still works — nothing was changed.
            const stillOld = await request(app).post(LOGIN).send({email, password});
            expect(stillOld.status).toBe(200);
        });

        it("should reject an unknown token with 410 TokenExpiredOrUsed", async () => {
            const res = await request(app)
                .post(RESET)
                .set("Idempotency-Key", idemKey())
                .send({token: "definitely-not-a-real-token", password: "brand-new-pw"});

            expect(res.status).toBe(410);
            expect(res.body.error.code).toBe("TokenExpiredOrUsed");
        });

        it("should reject a malformed body (short password) with 400 ValidationError", async () => {
            const {email} = await registerUser(app);
            const token = await forgotAndGetToken(app, email);

            const res = await request(app).post(RESET).set("Idempotency-Key", idemKey()).send({token, password: "short"});

            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
        });

        it("should reject a missing Idempotency-Key with 400 IdempotencyKeyRequired", async () => {
            const res = await request(app).post(RESET).send({token: "anything", password: "brand-new-pw"});

            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("IdempotencyKeyRequired");
        });
    });

    describe("POST /auth/change-password", () => {
        it("should change the password and revoke OTHER sessions, keeping the caller's (rule 6)", async () => {
            const {email, password} = await registerUser(app);
            const caller = await login(app, email, password);
            const other = await login(app, email, password);
            const callerRefresh = cookieValue(caller.setCookie, REFRESH_COOKIE);
            const otherRefresh = cookieValue(other.setCookie, REFRESH_COOKIE);

            const res = await request(app)
                .post(CHANGE)
                .set("Cookie", caller.setCookie)
                .set("Idempotency-Key", idemKey())
                .send({currentPassword: password, newPassword: "brand-new-pw"});
            expect(res.status).toBe(200);

            // The caller's own session still refreshes; the other device is dead.
            const callerRefreshRes = await request(app).post(REFRESH).set("Cookie", `${REFRESH_COOKIE}=${callerRefresh}`);
            expect(callerRefreshRes.status).toBe(200);
            const otherRefreshRes = await request(app).post(REFRESH).set("Cookie", `${REFRESH_COOKIE}=${otherRefresh}`);
            expect(otherRefreshRes.status).toBe(401);

            // The new password logs in; the old one no longer does.
            const newLogin = await request(app).post(LOGIN).send({email, password: "brand-new-pw"});
            expect(newLogin.status).toBe(200);
            const oldLogin = await request(app).post(LOGIN).send({email, password});
            expect(oldLogin.status).toBe(401);
        });

        it("should reject a wrong current password with 401 InvalidCredentials and change nothing (rule 5)", async () => {
            const {email, password} = await registerUser(app);
            const caller = await login(app, email, password);

            const res = await request(app)
                .post(CHANGE)
                .set("Cookie", caller.setCookie)
                .set("Idempotency-Key", idemKey())
                .send({currentPassword: "wrong-current-pw", newPassword: "brand-new-pw"});

            expect(res.status).toBe(401);
            expect(res.body.error.code).toBe("InvalidCredentials");

            // The original password still works — nothing changed.
            const stillOld = await request(app).post(LOGIN).send({email, password});
            expect(stillOld.status).toBe(200);
        });

        it("should reject an unauthenticated request with 401", async () => {
            const res = await request(app)
                .post(CHANGE)
                .set("Idempotency-Key", idemKey())
                .send({currentPassword: "supersecret", newPassword: "brand-new-pw"});

            expect(res.status).toBe(401);
        });

        it("should reject a malformed body (short newPassword) with 400 ValidationError", async () => {
            const {email, password} = await registerUser(app);
            const caller = await login(app, email, password);

            const res = await request(app)
                .post(CHANGE)
                .set("Cookie", caller.setCookie)
                .set("Idempotency-Key", idemKey())
                .send({currentPassword: password, newPassword: "short"});

            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
        });

        it("should reject a missing Idempotency-Key with 400 IdempotencyKeyRequired", async () => {
            const {email, password} = await registerUser(app);
            const caller = await login(app, email, password);

            const res = await request(app)
                .post(CHANGE)
                .set("Cookie", caller.setCookie)
                .send({currentPassword: password, newPassword: "brand-new-pw"});

            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("IdempotencyKeyRequired");
        });
    });
});
