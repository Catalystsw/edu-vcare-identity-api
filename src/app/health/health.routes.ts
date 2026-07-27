import {Router} from "express";
import type {Request, Response} from "express";
import {pingDB} from "../../lib/knex/knex";
import {pingRedis} from "../../lib/redis/redis";

/**
 * GET /api/health — verifies PostgreSQL and Redis (§8). 200 when both are
 * reachable, 503 (degraded) naming the down dependency. Used by liveness /
 * readiness probes and the runbook's first triage step.
 */
export const healthRoutes = Router();

healthRoutes.get("/health", async (_req: Request, res: Response) => {
    const deps = {postgres: "up", redis: "up"} as Record<string, "up" | "down">;

    await Promise.all([
        pingDB().catch(() => {
            deps.postgres = "down";
        }),
        pingRedis().catch(() => {
            deps.redis = "down";
        }),
    ]);

    const healthy = deps.postgres === "up" && deps.redis === "up";
    res.status(healthy ? 200 : 503).json({
        status: healthy ? "ok" : "degraded",
        dependencies: deps,
    });
});
