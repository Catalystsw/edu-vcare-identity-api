import type {Request, Response, NextFunction} from "express";
import {rateLimit, RateLimitedError} from "../../../src/lib/http/rate-limit";
import {redis} from "../../../src/lib/redis/redis";

jest.mock("../../../src/lib/redis/redis", () => ({
    __esModule: true,
    redis: {eval: jest.fn()},
}));

const mockedRedis = redis as unknown as {eval: jest.Mock};

const req = {ip: "1.2.3.4"} as unknown as Request;
const res = {} as unknown as Response;
const opts = {windowMs: 60000, max: 3, keyBy: (r: Request) => r.ip ?? "x"};

describe("rateLimit — atomic counter", () => {
    it("counts via a single atomic EVAL (no separate INCR/PEXPIRE that could orphan a no-TTL key)", async () => {
        mockedRedis.eval.mockResolvedValue(1);
        const next = jest.fn() as unknown as NextFunction;

        await rateLimit("login", opts)(req, res, next);

        // Exactly one Redis round-trip: INCR + conditional PEXPIRE fused in the script.
        expect(mockedRedis.eval).toHaveBeenCalledTimes(1);
        expect(mockedRedis.eval).toHaveBeenCalledWith(expect.any(String), 1, "rl:login:1.2.3.4", 60000);
        expect(next).toHaveBeenCalledWith();
    });

    it("allows requests up to max and rejects the (max+1)-th with RateLimited", async () => {
        mockedRedis.eval.mockResolvedValue(4); // over max=3
        const next = jest.fn() as unknown as NextFunction;

        await rateLimit("login", opts)(req, res, next);

        expect(next).toHaveBeenCalledWith(RateLimitedError);
    });

    it("fails OPEN when Redis is unavailable (never takes the request path down)", async () => {
        mockedRedis.eval.mockRejectedValue(new Error("redis down"));
        const next = jest.fn() as unknown as NextFunction;

        await rateLimit("login", opts)(req, res, next);

        expect(next).toHaveBeenCalledWith();
    });

    it("fails CLOSED when Redis is unavailable and failClosed:true (credential surface)", async () => {
        mockedRedis.eval.mockRejectedValue(new Error("redis down"));
        const next = jest.fn() as unknown as NextFunction;

        await rateLimit("login", {...opts, failClosed: true})(req, res, next);

        // A Redis outage must NOT open a credential-verification surface (A04/A07).
        expect(next).toHaveBeenCalledWith(RateLimitedError);
    });
});
