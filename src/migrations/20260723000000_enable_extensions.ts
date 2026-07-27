import type {Knex} from "knex";

// Enables pgcrypto so `gen_random_uuid()` is available for public_id defaults.
// Raw SQL only (schema builder forbidden), append-only (§7 / write-migration skill).

export async function up(knex: Knex): Promise<void> {
    await knex.raw(`CREATE EXTENSION IF NOT EXISTS pgcrypto;`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP EXTENSION IF EXISTS pgcrypto;`);
}
