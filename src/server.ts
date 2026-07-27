import "reflect-metadata";
import {createApp} from "./app";
import {env} from "./lib/config/env";
import {registerContainer} from "./lib/di/container";
import {db} from "./lib/knex/knex";
import {redis} from "./lib/redis/redis";
import {logger} from "./lib/logger/logger";

async function main(): Promise<void> {
    registerContainer();

    // Establish the Redis connection (client is lazyConnect).
    await redis.connect();
    // Verify the DB is reachable before accepting traffic.
    await db.raw("SELECT 1");

    const app = createApp();
    const server = app.listen(env.port, () => {
        logger.info("identity-service listening", {port: env.port, env: env.nodeEnv});
    });

    const shutdown = async (signal: string): Promise<void> => {
        logger.info("shutting down", {signal});
        server.close();
        await Promise.allSettled([db.destroy(), redis.quit()]);
        process.exit(0);
    };

    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
    logger.error("failed to start", {error: (err as Error).message, stack: (err as Error).stack});
    process.exit(1);
});
