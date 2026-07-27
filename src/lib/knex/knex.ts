import knex from "knex";
import config from "./knexfile";

export const db = knex(config);

/**
 * Liveness check for the DB — used by /api/health.
 */
export async function pingDB(): Promise<void> {
    await db.raw("SELECT 1");
}
