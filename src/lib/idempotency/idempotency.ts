import type {Request, Response, NextFunction} from "express";
import {redis} from "../redis/redis";
import {AppError} from "../error/AppError";
import {logger} from "../logger/logger";

const TTL_SECONDS = 24 * 60 * 60; // cache a completed response for 24h (§10)

interface StoredResponse {
    statusCode: number;
    body: unknown;
}

/**
 * Redis-backed idempotency middleware for state-changing routes (§10). The first
 * request with a given `Idempotency-Key` executes and its response is cached;
 * retries with the same key return the cached response. With `{strict:true}` a
 * missing key is a 400.
 *
 * The cache key is namespaced by the authenticated principal (user id, else calling
 * service client id, else `anon`) AND the operation (method + route path) so a
 * replayed key can never return another caller's cached body (A01 broken access
 * control). This middleware runs AFTER `authenticate`/`requireServiceToken`, so
 * `req.user`/`req.service` are already populated on protected routes.
 */
export function idempotency(opts: {strict?: boolean} = {}) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        const key = req.header("Idempotency-Key");

        if (!key) {
            if (opts.strict) {
                return next(new AppError("Idempotency-Key header is required", 400, "IdempotencyKeyRequired"));
            }
            return next();
        }

        const principal = req.user?.userId ?? req.service?.clientId ?? "anon";
        const redisKey = `idem:${principal}:${req.method}:${req.baseUrl}${req.path}:${key}`;

        try {
            const cached = await redis.get(redisKey);
            if (cached) {
                const stored = JSON.parse(cached) as StoredResponse;
                // Deliberately store/replay ONLY {statusCode, body} — never Set-Cookie.
                // A Set-Cookie may carry a secret (e.g. the raw refresh token on login), and
                // the cache lives in Redis for 24h; persisting it would store a replayable
                // token at rest (§7/§8/§14). Cookie-minting flows are exempted from
                // idempotency instead (see auth/routes.ts — login is not idempotent).
                res.status(stored.statusCode).json(stored.body);
                return;
            }
        } catch (err) {
            // Degrade gracefully (§11): if Redis is unavailable, proceed without idempotency.
            logger.warn("Idempotency read failed; proceeding", {error: (err as Error).message});
            return next();
        }

        // Capture the response body so it can be cached on a successful send.
        const originalJson = res.json.bind(res);
        res.json = (body: unknown): Response => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
                const stored: StoredResponse = {statusCode: res.statusCode, body};
                redis
                    .set(redisKey, JSON.stringify(stored), "EX", TTL_SECONDS)
                    .catch((err) => logger.warn("Idempotency write failed", {error: (err as Error).message}));
            }
            return originalJson(body);
        };

        next();
    };
}
