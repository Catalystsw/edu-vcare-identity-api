import {randomUUID} from "crypto";
import request from "supertest";
import type {Express} from "express";
import {createApp} from "../../src/app";
import {registerContainer} from "../../src/lib/di/container";
import {db} from "../../src/lib/knex/knex";
import {redis} from "../../src/lib/redis/redis";
import {sendVerificationEmail} from "../../src/app/email-verification/notification/verification-email.notifier";

/**
 * Integration: real HTTP (supertest) against the REAL wiring — real
 * EmailVerificationService, repositories, the `auth` reader/writer seams, Postgres,
 * and Redis (§12). The ONLY mock is the verification-email notifier: it is the one
 * genuinely system-external boundary (email delivery, §18), and mocking it is also
 * the only way to observe the RAW single-use token — the API never returns or stores
 * it in the clear, so a test can only drive `verify-email` by capturing what would
 * have been emailed. Nothing else (no repo/service/DB/Redis) is mocked.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * REQUIRES LIVE INFRA — these tests do NOT run without Postgres + Redis:
 *     docker compose up -d postgres redis && npm run migrate
 *     npm run test:integration
 * ────────────────────────────────────────────────────────────────────────────
 *
 * State is seeded/cleaned via real DB calls and truncated per test; Redis is flushed
 * per test so rate-limit (resend 5/hr per IP+email) and idempotency counters never
 * leak between cases.
 */

// The notifier is the sole system-external seam — mock ONLY this (§12). It also lets us
// capture the raw token that `verify-email` needs (never exposed by the API otherwise).
jest.mock("../../src/app/email-verification/notification/verification-email.notifier", () => ({
    __esModule: true,
    sendVerificationEmail: jest.fn().mockResolvedValue(undefined),
}));

const mockedNotifier = sendVerificationEmail as jest.MockedFunction<typeof sendVerificationEmail>;

const REGISTER = "/api/auth/register";
const VERIFY = "/api/auth/verify-email";
const RESEND = "/api/auth/resend-verification";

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
        email: `verify-${randomUUID()}@example.com`,
        password: "supersecret",
        fullName: "Verify User",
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

/** The raw token handed to the (mocked) notifier on the most recent resend. */
function lastEmailedToken(): string {
    const {calls} = mockedNotifier.mock;
    return calls[calls.length - 1][1];
}

/** Register a user then resend to obtain a live raw verification token via the notifier. */
async function registerAndGetToken(app: Express): Promise<{email: string; token: string}> {
    const body = validRegister();
    await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);
    await request(app).post(RESEND).set("Idempotency-Key", idemKey()).send({email: body.email});
    return {email: body.email, token: lastEmailedToken()};
}

describe("email-verification (integration)", () => {
    let app: Express;

    beforeAll(async () => {
        registerContainer();
        if (redis.status === "wait") await redis.connect();
        app = createApp();
    });

    beforeEach(async () => {
        await redis.flushdb();
        await db.raw("TRUNCATE users, refresh_tokens, email_verifications RESTART IDENTITY CASCADE");
        mockedNotifier.mockClear();
        mockedNotifier.mockResolvedValue(undefined);
    });

    afterAll(async () => {
        await db.raw("TRUNCATE users, refresh_tokens, email_verifications RESTART IDENTITY CASCADE");
        await Promise.allSettled([db.destroy(), redis.quit()]);
    });

    describe("POST /auth/verify-email", () => {
        it("should verify a valid token → set both timestamps atomically, leaving status pending (rules 3, 4)", async () => {
            const {email, token} = await registerAndGetToken(app);

            const res = await request(app).post(VERIFY).set("Idempotency-Key", idemKey()).send({token});

            expect(res.status).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.email).toBe(email);
            expect(res.body.data.emailVerifiedAt).not.toBeNull();
            // Status is untouched by verification — a pending user stays pending (rule 4).
            expect(res.body.data.status).toBe("pending");

            const user = await db("users").select("email_verified_at", "status").where({email}).first();
            expect(user.email_verified_at).not.toBeNull();
            expect(user.status).toBe("pending");
            // The consumed token row carries verified_at, written in the same trx (rule 3).
            const row = await db("email_verifications")
                .join("users", "users.id", "email_verifications.user_id")
                .where("users.email", email)
                .select("email_verifications.verified_at")
                .first();
            expect(row.verified_at).not.toBeNull();
        });

        it("should be single-use → 200 the first time, 410 TokenExpiredOrUsed the second (rule 1)", async () => {
            const {token} = await registerAndGetToken(app);

            const first = await request(app).post(VERIFY).set("Idempotency-Key", idemKey()).send({token});
            expect(first.status).toBe(200);

            // A DIFFERENT idempotency key so the request actually re-executes (not a cached replay).
            const second = await request(app).post(VERIFY).set("Idempotency-Key", idemKey()).send({token});
            expect(second.status).toBe(410);
            expect(second.body.error.code).toBe("TokenExpiredOrUsed");
        });

        it("should reject an unknown token with 410 TokenExpiredOrUsed", async () => {
            const res = await request(app)
                .post(VERIFY)
                .set("Idempotency-Key", idemKey())
                .send({token: "definitely-not-a-real-token"});

            expect(res.status).toBe(410);
            expect(res.body.error.code).toBe("TokenExpiredOrUsed");
        });

        it("should reject a malformed body (missing token) with 400 ValidationError", async () => {
            const res = await request(app).post(VERIFY).set("Idempotency-Key", idemKey()).send({});

            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
        });

        it("should reject a missing Idempotency-Key with 400 IdempotencyKeyRequired", async () => {
            const res = await request(app).post(VERIFY).send({token: "anything"});

            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("IdempotencyKeyRequired");
        });
    });

    describe("POST /auth/resend-verification", () => {
        it("should invalidate the prior token so only the freshly-issued one verifies (rule 7)", async () => {
            const body = validRegister();
            await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);

            await request(app).post(RESEND).set("Idempotency-Key", idemKey()).send({email: body.email});
            const oldToken = lastEmailedToken();

            await request(app).post(RESEND).set("Idempotency-Key", idemKey()).send({email: body.email});
            const newToken = lastEmailedToken();
            expect(newToken).not.toBe(oldToken);

            // Exactly one outstanding token remains after the re-issue.
            const user = await db("users").select("id").where({email: body.email}).first();
            const outstanding = await db("email_verifications")
                .where({user_id: user.id})
                .whereNull("verified_at");
            expect(outstanding).toHaveLength(1);

            // The pre-resend token is dead → 410; the fresh one verifies → 200.
            const stale = await request(app).post(VERIFY).set("Idempotency-Key", idemKey()).send({token: oldToken});
            expect(stale.status).toBe(410);
            const fresh = await request(app).post(VERIFY).set("Idempotency-Key", idemKey()).send({token: newToken});
            expect(fresh.status).toBe(200);
        });

        it("should return an identical 200 for an unknown email and issue no token (no enumeration, rule 8)", async () => {
            const res = await request(app)
                .post(RESEND)
                .set("Idempotency-Key", idemKey())
                .send({email: `ghost-${randomUUID()}@example.com`});

            expect(res.status).toBe(200);
            expect(res.body.data.message).toBe("ok");
            expect(mockedNotifier).not.toHaveBeenCalled();
        });

        it("should return 200 but issue NO new token for an already-verified account (rule 9)", async () => {
            const {email, token} = await registerAndGetToken(app);
            await request(app).post(VERIFY).set("Idempotency-Key", idemKey()).send({token});

            const user = await db("users").select("id").where({email}).first();
            const before = await db("email_verifications").where({user_id: user.id}).count<{count: string}[]>("* as count");
            mockedNotifier.mockClear();

            const res = await request(app).post(RESEND).set("Idempotency-Key", idemKey()).send({email});

            expect(res.status).toBe(200);
            expect(res.body.data.message).toBe("ok");
            expect(mockedNotifier).not.toHaveBeenCalled();
            const after = await db("email_verifications").where({user_id: user.id}).count<{count: string}[]>("* as count");
            expect(Number(after[0].count)).toBe(Number(before[0].count));
        });

        it("should reject a malformed email with 400 ValidationError", async () => {
            const res = await request(app)
                .post(RESEND)
                .set("Idempotency-Key", idemKey())
                .send({email: "not-an-email"});

            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
        });

        it("should reject a missing Idempotency-Key with 400 IdempotencyKeyRequired", async () => {
            const res = await request(app).post(RESEND).send({email: `x-${randomUUID()}@example.com`});

            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("IdempotencyKeyRequired");
        });
    });
});
