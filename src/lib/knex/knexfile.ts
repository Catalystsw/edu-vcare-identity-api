import path from "path";
import type {Knex} from "knex";
import {env} from "../config/env";

/**
 * Knex config. Migrations are raw-SQL .ts files under src/migrations. The
 * directory resolves relative to this file so it works both under tsx
 * (src/lib/knex → src/migrations) and compiled (dist/lib/knex → dist/migrations).
 */
const config: Knex.Config = {
    client: "pg",
    connection: env.databaseUrl,
    pool: {
        min: 0,
        max: 10,
    },
    migrations: {
        directory: path.resolve(__dirname, "../../migrations"),
        loadExtensions: [".ts", ".js"],
    },
};

export default config;
