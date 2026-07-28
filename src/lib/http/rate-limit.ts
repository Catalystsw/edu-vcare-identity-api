import type {Request, Response, NextFunction} from "express";
import {redis} from "../redis/redis";
import {AppError} from "../error/AppError";
import {logger} from "../logger/logger";
import type {RateLimitOptions} from "./types";

/** 429 raised when a rate-limited surface is exceeded (§14/§15). */
export const RateLimitedError = new AppError("Too many requests", 429, "RateLimited");

/**
 * Atomic fixed-window counter: INCR the key and, only on the first hit, set the
 * window TTL — in ONE server-side step. A single EVAL cannot be interrupted between
 * the INCR and the PEXPIRE, so a crash can never orphan a no-TTL (never-resetting)
 * key the way a two-round-trip INCR-then-PEXPIRE could.
 */
const INCR_WITH_TTL = `
    local count = redis.call('INCR', KEYS[1])
    if count == 1 then
        redis.call('PEXPIRE', KEYS[1], ARGV[1])
    end
    return count
`;

/**
 * Redis-backed fixed-window rate limiter (§14, spec §9.4). Counts requests per
 * `keyBy` bucket within `windowMs`; the (window+1)-th request in the window is
 * rejected with 429. By default fails OPEN: if Redis is unavailable the request is
 * logged and allowed through — a rate limiter must never take the request path down
 * (§11). With `failClosed:true` a Redis outage instead REJECTS with 429, so a Redis
 * outage cannot expose a credential-verification surface to unthrottled attempts
 * (A04/A07) — wired on POST /auth/login and POST /internal/auth/token.
 *
 *   rateLimit("login",    {windowMs: toMs("15m"), max: 10, keyBy: byIpAndEmail, failClosed: true})
 *   rateLimit("register", {windowMs: toMs("1h"),  max: 5,  keyBy: byIp})
 */
export function rateLimit(name: string, opts: RateLimitOptions) {
    return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
        let key: string;
        try {
            key = `rl:${name}:${opts.keyBy(req)}`;
        } catch (err) {
            logger.warn("Rate limit key derivation failed; allowing", {
                limiter: name,
                error: (err as Error).message,
            });
            return next();
        }

        try {
            const count = (await redis.eval(INCR_WITH_TTL, 1, key, opts.windowMs)) as number;
            if (count > opts.max) {
                return next(RateLimitedError);
            }
            next();
        } catch (err) {
            if (opts.failClosed) {
                // Fail closed (A04/A07): on a credential-verification surface a Redis
                // outage must NOT allow unthrottled attempts — reject with 429.
                logger.warn("Rate limit check failed; rejecting (fail-closed)", {
                    limiter: name,
                    error: (err as Error).message,
                });
                return next(RateLimitedError);
            }
            // Fail open (§11): never crash the request path on a Redis outage.
            logger.warn("Rate limit check failed; allowing", {
                limiter: name,
                error: (err as Error).message,
            });
            next();
        }
    };
}
