import type {Request, Response, NextFunction} from "express";
import {createHash} from "node:crypto";
import {redis} from "../redis/redis";
import {AppError} from "../error/AppError";
import {logger} from "../logger/logger";

const TTL_SECONDS = 24 * 60 * 60; // cache a completed response for 24h (§10)

interface StoredResponse {
    // `in-flight` = another request holds the claim and is still executing; `done` = a
    // completed response is cached for replay.
    state: "in-flight" | "done";
    // sha256 of the request body — a retry that reuses the key with a DIFFERENT body is a
    // client bug / attack and must be rejected, never silently served the wrong cached body.
    fingerprint: string;
    statusCode?: number;
    body?: unknown;
}

/** sha256 of the (parsed) request body so a reused key can be bound to one exact payload. */
function fingerprintBody(req: Request): string {
    return createHash("sha256").update(JSON.stringify(req.body ?? {})).digest("hex");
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
        const fingerprint = fingerprintBody(req);

        try {
            const cached = await redis.get(redisKey);
            if (cached) {
                const stored = JSON.parse(cached) as StoredResponse;
                // A reused key MUST carry the same body — otherwise a client bug (or an attacker
                // replaying a key with a mutated payload) would be served the wrong result.
                if (stored.fingerprint !== fingerprint) {
                    return next(
                        new AppError(
                            "Idempotency-Key was reused with a different request body",
                            422,
                            "IdempotencyKeyReuse",
                        ),
                    );
                }
                if (stored.state === "in-flight") {
                    // A concurrent request with the same key is still executing — do NOT run a
                    // second copy of a state-changing operation; tell the client to retry.
                    return next(
                        new AppError(
                            "A request with this Idempotency-Key is already in progress",
                            409,
                            "IdempotencyKeyInFlight",
                        ),
                    );
                }
                // Deliberately store/replay ONLY {statusCode, body} — never Set-Cookie.
                // A Set-Cookie may carry a secret (e.g. the raw refresh token on login), and
                // the cache lives in Redis for 24h; persisting it would store a replayable
                // token at rest (§7/§8/§14). Cookie-minting flows are exempted from
                // idempotency instead (see auth/routes.ts — login is not idempotent).
                res.status(stored.statusCode as number).json(stored.body);
                return;
            }
        } catch (err) {
            // Degrade gracefully (§11): if Redis is unavailable, proceed without idempotency.
            logger.warn("Idempotency read failed; proceeding", {error: (err as Error).message});
            return next();
        }

        // Atomically CLAIM the key (`SET … NX`) before running the handler. If two requests with
        // the same key race, exactly one wins the claim; the loser sees the in-flight marker and
        // is 409'd above — they can never both execute the state-changing operation.
        const claim: StoredResponse = {state: "in-flight", fingerprint};
        let won: string | null;
        try {
            won = await redis.set(redisKey, JSON.stringify(claim), "EX", TTL_SECONDS, "NX");
        } catch (err) {
            logger.warn("Idempotency claim failed; proceeding", {error: (err as Error).message});
            return next();
        }
        if (won === null) {
            // Lost the race between the GET above and this SET NX — another request just claimed.
            return next(
                new AppError(
                    "A request with this Idempotency-Key is already in progress",
                    409,
                    "IdempotencyKeyInFlight",
                ),
            );
        }

        // Capture the response body so it can replace the claim on a successful send.
        const originalJson = res.json.bind(res);
        res.json = (body: unknown): Response => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
                const stored: StoredResponse = {state: "done", fingerprint, statusCode: res.statusCode, body};
                redis
                    .set(redisKey, JSON.stringify(stored), "EX", TTL_SECONDS)
                    .catch((err) => logger.warn("Idempotency write failed", {error: (err as Error).message}));
            } else {
                // Non-2xx: release the claim so the client can legitimately retry the operation.
                redis
                    .del(redisKey)
                    .catch((err) => logger.warn("Idempotency claim release failed", {error: (err as Error).message}));
            }
            return originalJson(body);
        };

        next();
    };
}
