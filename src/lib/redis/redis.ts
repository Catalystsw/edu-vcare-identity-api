import Redis from "ioredis";
import {env} from "../config/env";
import {logger} from "../logger/logger";

/**
 * Shared ioredis client. Constructed lazily so importing this module doesn't
 * force a connection (tests may never touch Redis). server.ts connects it on
 * boot; the CacheProvider and health check reuse this same instance.
 */
export const redis = new Redis(env.redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 3,
});

redis.on("error", (err: Error) => {
    logger.error("Redis error", {error: err.message});
});

/**
 * Liveness check for Redis — used by /api/health.
 */
export async function pingRedis(): Promise<void> {
    await redis.ping();
}
