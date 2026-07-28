import type {Request, Response, NextFunction} from "express";
import {idempotency} from "../../../src/lib/idempotency/idempotency";
import {redis} from "../../../src/lib/redis/redis";

// Redis is a collaborator — mocked here (the only place mocks live, §12).
jest.mock("../../../src/lib/redis/redis", () => ({
    __esModule: true,
    redis: {get: jest.fn(), set: jest.fn().mockResolvedValue("OK")},
}));

const mockedRedis = redis as unknown as {get: jest.Mock; set: jest.Mock};

/** Minimal express-like Response that tracks headers (case-insensitively) + the sent body/status. */
function fakeRes(): Response & {sent: {status: number; body: unknown}; headers: Record<string, unknown>} {
    const headers: Record<string, unknown> = {};
    const res = {
        statusCode: 200,
        sent: {status: 0, body: undefined as unknown},
        headers,
        setHeader(name: string, value: unknown) {
            headers[name.toLowerCase()] = value;
            return this;
        },
        getHeader(name: string) {
            return headers[name.toLowerCase()];
        },
        status(code: number) {
            this.statusCode = code;
            this.sent.status = code;
            return this;
        },
        json(body: unknown) {
            this.sent.body = body;
            return this;
        },
    };
    return res as unknown as Response & {sent: {status: number; body: unknown}; headers: Record<string, unknown>};
}

function fakeReq(
    key?: string,
    extra: Partial<{
        method: string;
        baseUrl: string;
        path: string;
        user: {userId: string};
        service: {clientId: string};
    }> = {},
): Request {
    return {
        header: (name: string) => (name === "Idempotency-Key" ? key : undefined),
        method: extra.method ?? "POST",
        baseUrl: extra.baseUrl ?? "/auth",
        path: extra.path ?? "/me",
        user: extra.user,
        service: extra.service,
    } as unknown as Request;
}

describe("idempotency middleware", () => {
    it("caches only {statusCode, body} on a successful response", async () => {
        mockedRedis.get.mockResolvedValue(null);
        const req = fakeReq("K1");
        const res = fakeRes();
        const next = jest.fn() as unknown as NextFunction;

        await idempotency({strict: true})(req, res, next);
        expect(next).toHaveBeenCalledTimes(1);

        res.status(201).json({success: true, data: {id: 1}});

        expect(mockedRedis.set).toHaveBeenCalledTimes(1);
        const stored = JSON.parse(mockedRedis.set.mock.calls[0][1]);
        expect(stored).toEqual({statusCode: 201, body: {success: true, data: {id: 1}}});
    });

    it("NEVER persists Set-Cookie (a cookie may carry the raw refresh token — §7/§8/§14)", async () => {
        mockedRedis.get.mockResolvedValue(null);
        const req = fakeReq("K1");
        const res = fakeRes();
        const next = jest.fn() as unknown as NextFunction;

        await idempotency({strict: true})(req, res, next);

        // Even if a handler sets cookies before sending, they must not reach the cache.
        res.setHeader("Set-Cookie", ["refresh_token=SECRET; HttpOnly"]);
        res.status(200).json({success: true, data: {id: 1}});

        const stored = JSON.parse(mockedRedis.set.mock.calls[0][1]);
        expect(stored).not.toHaveProperty("setCookie");
        expect(mockedRedis.set.mock.calls[0][1]).not.toContain("SECRET");
        expect(mockedRedis.set.mock.calls[0][1]).not.toContain("refresh_token");
    });

    it("replays a cached response (statusCode + body only, no Set-Cookie header)", async () => {
        const cached = JSON.stringify({statusCode: 201, body: {success: true, data: {id: 9}}});
        mockedRedis.get.mockResolvedValue(cached);
        const req = fakeReq("K2");
        const res = fakeRes();
        const next = jest.fn() as unknown as NextFunction;

        await idempotency({strict: true})(req, res, next);

        // Short-circuits — the handler never runs on a cached hit.
        expect(next).not.toHaveBeenCalled();
        expect(res.getHeader("set-cookie")).toBeUndefined();
        expect(res.sent.status).toBe(201);
        expect(res.sent.body).toEqual({success: true, data: {id: 9}});
    });

    it("namespaces the cache key by principal + method + route so a replayed key cannot leak another caller's body (A01)", async () => {
        mockedRedis.get.mockResolvedValue(null);
        const next = jest.fn() as unknown as NextFunction;

        // Same Idempotency-Key + same route, two DIFFERENT authenticated users.
        const reqA = fakeReq("SHARED", {user: {userId: "1"}, method: "PATCH", baseUrl: "/auth", path: "/me"});
        const reqB = fakeReq("SHARED", {user: {userId: "2"}, method: "PATCH", baseUrl: "/auth", path: "/me"});

        await idempotency({strict: true})(reqA, fakeRes(), next);
        await idempotency({strict: true})(reqB, fakeRes(), next);

        const keyA = mockedRedis.get.mock.calls[0][0];
        const keyB = mockedRedis.get.mock.calls[1][0];
        expect(keyA).toBe("idem:1:PATCH:/auth/me:SHARED");
        expect(keyB).toBe("idem:2:PATCH:/auth/me:SHARED");
        expect(keyA).not.toBe(keyB); // no cross-principal replay
    });

    it("still replays for the SAME principal + key + route", async () => {
        const cached = JSON.stringify({statusCode: 200, body: {success: true, data: {id: 7}}});
        mockedRedis.get.mockResolvedValue(cached);
        const next = jest.fn() as unknown as NextFunction;
        const req = fakeReq("K3", {user: {userId: "42"}, method: "PATCH", baseUrl: "/auth", path: "/me"});
        const res = fakeRes();

        await idempotency({strict: true})(req, res, next);

        expect(mockedRedis.get).toHaveBeenCalledWith("idem:42:PATCH:/auth/me:K3");
        expect(next).not.toHaveBeenCalled();
        expect(res.sent.status).toBe(200);
        expect(res.sent.body).toEqual({success: true, data: {id: 7}});
    });

    it("falls back to service clientId, else 'anon', for the principal segment", async () => {
        mockedRedis.get.mockResolvedValue(null);
        const next = jest.fn() as unknown as NextFunction;

        const svc = fakeReq("K4", {service: {clientId: "care-service"}, method: "PATCH", baseUrl: "/internal", path: "/users/1/status"});
        await idempotency({strict: true})(svc, fakeRes(), next);
        expect(mockedRedis.get).toHaveBeenCalledWith("idem:care-service:PATCH:/internal/users/1/status:K4");

        const anon = fakeReq("K5", {method: "POST", baseUrl: "/auth", path: "/register"});
        await idempotency({strict: true})(anon, fakeRes(), next);
        expect(mockedRedis.get).toHaveBeenLastCalledWith("idem:anon:POST:/auth/register:K5");
    });

    it("rejects a strict request with no Idempotency-Key header (400)", async () => {
        const req = fakeReq(undefined);
        const res = fakeRes();
        const next = jest.fn() as unknown as NextFunction;

        await idempotency({strict: true})(req, res, next);

        const err = (next as jest.Mock).mock.calls[0][0];
        expect(err).toBeDefined();
        expect(err.statusCode).toBe(400);
        expect(err.code).toBe("IdempotencyKeyRequired");
    });
});
