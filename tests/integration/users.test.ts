import {randomUUID} from "crypto";
import request from "supertest";
import type {Express} from "express";
import {createApp} from "../../src/app";
import {registerContainer} from "../../src/lib/di/container";
import {db} from "../../src/lib/knex/knex";
import {redis} from "../../src/lib/redis/redis";

/**
 * Integration: real HTTP (supertest) against the REAL wiring — real UsersService,
 * UserStatusService, SessionService, repositories, Postgres, and Redis (§12). NOTHING
 * is mocked: the users slice has no system-external calls.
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
const usersPath = "/api/users";
const userPath = (id: number | string): string => `/api/users/${id}`;
const userSearchPath = (id: number | string): string => `/api/users/search?id=${id}`;
const statusPath = (id: number | string): string => `/api/users/${id}/status`;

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

/** Register (and optionally promote to admin), then log in; returns the id + auth cookies. */
async function makeUser(
    app: Express,
    opts: {admin?: boolean; overrides?: Partial<RegisterBody>} = {},
): Promise<{userId: number; email: string; setCookie: string[]}> {
    const body = validRegister(opts.overrides);
    await request(app).post(REGISTER).set("Idempotency-Key", idemKey()).send(body);
    if (opts.admin) {
        await db("users").where({email: body.email}).update({role: "admin"});
    }
    const login = await request(app).post(LOGIN).send({email: body.email, password: body.password});
    const user = await db("users").select("id").where({email: body.email}).first();
    return {userId: Number(user.id), email: body.email, setCookie: login.headers["set-cookie"] as unknown as string[]};
}

describe("users (integration)", () => {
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

    describe("GET /users — list (admin, cursor pagination)", () => {
        it("should 403 an authenticated non-admin", async () => {
            const patient = await makeUser(app);
            const res = await request(app).get(usersPath).set("Cookie", patient.setCookie);
            expect(res.status).toBe(403);
            expect(res.body.error.code).toBe("Forbidden");
        });

        it("should 401 an unauthenticated caller", async () => {
            const res = await request(app).get(usersPath);
            expect(res.status).toBe(401);
        });

        it("should page an admin through ALL users with no overlap and no gap, then hasMore=false", async () => {
            const admin = await makeUser(app, {admin: true});
            // create 4 more users → 5 total
            for (let i = 0; i < 4; i++) await makeUser(app);

            const first = await request(app).get(`${usersPath}?limit=2`).set("Cookie", admin.setCookie);
            expect(first.status).toBe(200);
            expect(first.body.data).toHaveLength(2);
            expect(first.body.meta.hasMore).toBe(true);
            expect(first.body.meta.nextCursor).toBeTruthy();
            // no password hash ever reaches the wire
            expect(JSON.stringify(first.body.data)).not.toMatch(/password_?hash|argon2/i);

            const seen = new Set<number>(first.body.data.map((u: {id: number}) => u.id));

            const second = await request(app)
                .get(`${usersPath}?limit=2&cursor=${encodeURIComponent(first.body.meta.nextCursor)}`)
                .set("Cookie", admin.setCookie);
            expect(second.status).toBe(200);
            expect(second.body.data).toHaveLength(2);
            second.body.data.forEach((u: {id: number}) => expect(seen.has(u.id)).toBe(false));
            second.body.data.forEach((u: {id: number}) => seen.add(u.id));

            const third = await request(app)
                .get(`${usersPath}?limit=2&cursor=${encodeURIComponent(second.body.meta.nextCursor)}`)
                .set("Cookie", admin.setCookie);
            expect(third.status).toBe(200);
            expect(third.body.data).toHaveLength(1);
            expect(third.body.meta.hasMore).toBe(false);
            expect(third.body.meta.nextCursor).toBeNull();
            expect(seen.size).toBe(5);
        });
    });

    describe("GET /users/:id — get (owner-or-admin)", () => {
        it("should let an owner read their own profile", async () => {
            const patient = await makeUser(app);
            const res = await request(app).get(userPath(patient.userId)).set("Cookie", patient.setCookie);
            expect(res.status).toBe(200);
            expect(res.body.data.id).toBe(patient.userId);
            expect(res.body.data).not.toHaveProperty("passwordHash");
        });

        it("should let an admin read any user", async () => {
            const admin = await makeUser(app, {admin: true});
            const target = await makeUser(app);
            const res = await request(app).get(userPath(target.userId)).set("Cookie", admin.setCookie);
            expect(res.status).toBe(200);
            expect(res.body.data.id).toBe(target.userId);
        });

        it("should 403 a non-owner non-admin (before existence disclosure)", async () => {
            const target = await makeUser(app);
            const other = await makeUser(app);
            const res = await request(app).get(userPath(target.userId)).set("Cookie", other.setCookie);
            expect(res.status).toBe(403);
            expect(res.body.error.code).toBe("Forbidden");
        });

        it("should 404 an admin targeting a non-existent id", async () => {
            const admin = await makeUser(app, {admin: true});
            const res = await request(app).get(userPath(999999)).set("Cookie", admin.setCookie);
            expect(res.status).toBe(404);
            expect(res.body.error.code).toBe("UserNotFound");
        });

        it("should 400 ValidationError on a non-numeric :id (never a 500 from a bigint cast)", async () => {
            const admin = await makeUser(app, {admin: true});
            const res = await request(app).get(userPath("abc")).set("Cookie", admin.setCookie);
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
        });
    });

    describe("GET /users/search?id= — get by query string (owner-or-admin)", () => {
        it("should let an owner read their own profile", async () => {
            const patient = await makeUser(app);
            const res = await request(app).get(userSearchPath(patient.userId)).set("Cookie", patient.setCookie);
            expect(res.status).toBe(200);
            expect(res.body.data.id).toBe(patient.userId);
            expect(res.body.data).not.toHaveProperty("passwordHash");
        });

        it("should let an admin read any user", async () => {
            const admin = await makeUser(app, {admin: true});
            const target = await makeUser(app);
            const res = await request(app).get(userSearchPath(target.userId)).set("Cookie", admin.setCookie);
            expect(res.status).toBe(200);
            expect(res.body.data.id).toBe(target.userId);
        });

        it("should 403 a non-owner non-admin (before existence disclosure)", async () => {
            const target = await makeUser(app);
            const other = await makeUser(app);
            const res = await request(app).get(userSearchPath(target.userId)).set("Cookie", other.setCookie);
            expect(res.status).toBe(403);
            expect(res.body.error.code).toBe("Forbidden");
        });

        it("should 404 an admin targeting a non-existent id", async () => {
            const admin = await makeUser(app, {admin: true});
            const res = await request(app).get(userSearchPath(999999)).set("Cookie", admin.setCookie);
            expect(res.status).toBe(404);
            expect(res.body.error.code).toBe("UserNotFound");
        });

        it("should 400 ValidationError on a non-numeric id query value", async () => {
            const admin = await makeUser(app, {admin: true});
            const res = await request(app).get(userSearchPath("abc")).set("Cookie", admin.setCookie);
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
        });

        it("should 400 ValidationError when id is missing", async () => {
            const admin = await makeUser(app, {admin: true});
            const res = await request(app).get("/api/users/search").set("Cookie", admin.setCookie);
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
        });

        it("should 401 an unauthenticated caller", async () => {
            const target = await makeUser(app);
            const res = await request(app).get(userSearchPath(target.userId));
            expect(res.status).toBe(401);
        });
    });

    describe("PATCH /users/:id/status — status change (admin)", () => {
        it("should 403 a non-admin caller without entering the service", async () => {
            const patient = await makeUser(app);
            const target = await makeUser(app);
            const res = await request(app)
                .patch(statusPath(target.userId))
                .set("Cookie", patient.setCookie)
                .set("Idempotency-Key", idemKey())
                .send({status: "active"});
            expect(res.status).toBe(403);
            expect(res.body.error.code).toBe("Forbidden");
        });

        it("should 400 IdempotencyKeyRequired when the header is missing", async () => {
            const admin = await makeUser(app, {admin: true});
            const target = await makeUser(app);
            const res = await request(app)
                .patch(statusPath(target.userId))
                .set("Cookie", admin.setCookie)
                .send({status: "active"});
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("IdempotencyKeyRequired");
        });

        it("should suspend a target: flip status, revoke ALL its sessions, and write one audit row (actor=admin public_id)", async () => {
            const admin = await makeUser(app, {admin: true});
            const target = await makeUser(app); // register seeds 'pending'
            // Promote to 'active' out-of-band (raw UPDATE, so NO audit row is written) so this
            // case exercises a genuine active → suspended transition (from_status = 'active')
            // and still asserts exactly ONE audit row (the suspend). Register never promotes.
            await db("users").where({id: target.userId}).update({status: "active"});
            const adminRow = await db("users").select("public_id").where({id: admin.userId}).first();

            const res = await request(app)
                .patch(statusPath(target.userId))
                .set("Cookie", admin.setCookie)
                .set("Idempotency-Key", idemKey())
                .send({status: "suspended", reason: "policy breach"});

            expect(res.status).toBe(200);
            expect(res.body.data.status).toBe("suspended");

            // status flipped in the DB
            const updated = await db("users").where({id: target.userId}).first();
            expect(updated.status).toBe("suspended");

            // ALL of the target's refresh tokens are revoked (Integration Case 3)
            const tokens = await db("refresh_tokens").where({user_id: target.userId});
            expect(tokens.length).toBeGreaterThan(0);
            expect(tokens.every((t) => t.revoked_at !== null)).toBe(true);

            // exactly one audit row, correct fields, server-resolved actor/source
            const events = await db("user_status_events").where({user_id: target.userId});
            expect(events).toHaveLength(1);
            expect(events[0].from_status).toBe("active");
            expect(events[0].to_status).toBe("suspended");
            expect(events[0].reason).toBe("policy breach");
            expect(events[0].source).toBe("public");
            expect(events[0].actor).toBe(adminRow.public_id);
        });

        it("should ignore a forged actor/source in the body (server-resolved only)", async () => {
            const admin = await makeUser(app, {admin: true});
            const target = await makeUser(app);
            const adminRow = await db("users").select("public_id").where({id: admin.userId}).first();

            const res = await request(app)
                .patch(statusPath(target.userId))
                .set("Cookie", admin.setCookie)
                .set("Idempotency-Key", idemKey())
                .send({status: "active", actor: "forged-actor", source: "internal"});

            // forbidNonWhitelisted rejects unknown fields → 400 ValidationError (body cannot forge)
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");

            // and a well-formed change still records the admin's own public_id / 'public'
            const ok = await request(app)
                .patch(statusPath(target.userId))
                .set("Cookie", admin.setCookie)
                .set("Idempotency-Key", idemKey())
                .send({status: "active"});
            expect(ok.status).toBe(200);
            const events = await db("user_status_events").where({user_id: target.userId});
            expect(events).toHaveLength(1);
            expect(events[0].actor).toBe(adminRow.public_id);
            expect(events[0].source).toBe("public");
        });

        it("should record a real pending→active transition then 400 the same-status no-op with NO new audit row", async () => {
            const admin = await makeUser(app, {admin: true});
            const target = await makeUser(app); // register seeds 'pending'

            // 1) A genuine pending → active transition: 200, and exactly ONE audit row whose
            //    from_status reflects the real seeded status (rule 5 — audit from_status).
            const activate = await request(app)
                .patch(statusPath(target.userId))
                .set("Cookie", admin.setCookie)
                .set("Idempotency-Key", idemKey())
                .send({status: "active"});
            expect(activate.status).toBe(200);
            expect(activate.body.data.status).toBe("active");
            const afterActivate = await db("user_status_events").where({user_id: target.userId});
            expect(afterActivate).toHaveLength(1);
            expect(afterActivate[0].from_status).toBe("pending");
            expect(afterActivate[0].to_status).toBe("active");

            // 2) The same-status no-op active → active: 400 InvalidStatusTransition and NO new
            //    audit row — the row count is unchanged at 1 (rule 6 — same-status no-op).
            const noop = await request(app)
                .patch(statusPath(target.userId))
                .set("Cookie", admin.setCookie)
                .set("Idempotency-Key", idemKey())
                .send({status: "active"});
            expect(noop.status).toBe(400);
            expect(noop.body.error.code).toBe("InvalidStatusTransition");
            const afterNoop = await db("user_status_events").where({user_id: target.userId});
            expect(afterNoop).toHaveLength(1);
        });

        it("should replay the cached response on a retry with the SAME Idempotency-Key and write NO second audit row", async () => {
            const admin = await makeUser(app, {admin: true});
            const target = await makeUser(app); // register seeds 'pending'
            const key = idemKey();

            const first = await request(app)
                .patch(statusPath(target.userId))
                .set("Cookie", admin.setCookie)
                .set("Idempotency-Key", key)
                .send({status: "active"});
            expect(first.status).toBe(200);
            expect(first.body.data.status).toBe("active");

            // The retry is served from the Redis cache (§10): the transition is NOT re-executed,
            // so it returns the stored 200 body verbatim instead of the 400 InvalidStatusTransition
            // that a genuine active → active no-op would produce.
            const retry = await request(app)
                .patch(statusPath(target.userId))
                .set("Cookie", admin.setCookie)
                .set("Idempotency-Key", key)
                .send({status: "active"});
            expect(retry.status).toBe(200);
            expect(retry.body).toEqual(first.body);

            // Exactly ONE audit row and one status flip — the replay never touched the DB.
            const events = await db("user_status_events").where({user_id: target.userId});
            expect(events).toHaveLength(1);
            const updated = await db("users").where({id: target.userId}).first();
            expect(updated.status).toBe("active");
        });

        it("should namespace the cache per principal — a second admin reusing the same key on the SAME target executes its own request", async () => {
            const adminA = await makeUser(app, {admin: true});
            const adminB = await makeUser(app, {admin: true});
            const target = await makeUser(app); // register seeds 'pending'
            const sharedKey = idemKey();

            const a = await request(app)
                .patch(statusPath(target.userId))
                .set("Cookie", adminA.setCookie)
                .set("Idempotency-Key", sharedKey)
                .send({status: "active"});
            expect(a.status).toBe(200);
            expect(a.body.data.status).toBe("active");

            // The caller is the ONLY variable: identical method, identical URL, identical key.
            // Everything but the `principal` segment of the cache key is held constant, so the
            // outcome isolates the principal dimension — a pass here cannot be explained by the
            // path segment differing. adminB must never be served adminA's cached body (A01
            // broken access control); it runs its own active → suspended transition instead.
            const b = await request(app)
                .patch(statusPath(target.userId))
                .set("Cookie", adminB.setCookie)
                .set("Idempotency-Key", sharedKey)
                .send({status: "suspended"});
            expect(b.status).toBe(200);
            // 'suspended' — NOT the 'active' body adminA cached under the same key.
            expect(b.body.data.status).toBe("suspended");

            const targetRow = await db("users").where({id: target.userId}).first();
            expect(targetRow.status).toBe("suspended");

            // Both transitions really executed: pending → active (adminA), active → suspended (adminB).
            const events = await db("user_status_events").where({user_id: target.userId}).orderBy("id", "asc");
            expect(events).toHaveLength(2);
            expect(events[0].to_status).toBe("active");
            expect(events[1].from_status).toBe("active");
            expect(events[1].to_status).toBe("suspended");
        });

        it("should 404 when the target does not exist", async () => {
            const admin = await makeUser(app, {admin: true});
            const res = await request(app)
                .patch(statusPath(999999))
                .set("Cookie", admin.setCookie)
                .set("Idempotency-Key", idemKey())
                .send({status: "active"});
            expect(res.status).toBe(404);
            expect(res.body.error.code).toBe("UserNotFound");
        });

        it("should 400 ValidationError on a non-numeric :id (never a 500 from a bigint cast)", async () => {
            const admin = await makeUser(app, {admin: true});
            const res = await request(app)
                .patch(statusPath("abc"))
                .set("Cookie", admin.setCookie)
                .set("Idempotency-Key", idemKey())
                .send({status: "active"});
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
        });

        it("should 400 ValidationError on an invalid status value", async () => {
            const admin = await makeUser(app, {admin: true});
            const target = await makeUser(app);
            const res = await request(app)
                .patch(statusPath(target.userId))
                .set("Cookie", admin.setCookie)
                .set("Idempotency-Key", idemKey())
                .send({status: "banana"});
            expect(res.status).toBe(400);
            expect(res.body.error.code).toBe("ValidationError");
        });
    });
});
