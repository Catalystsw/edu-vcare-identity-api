import {db} from "../../src/lib/knex/knex";

/** Truncate the given tables (integration cleanup). Restarts identity sequences. */
export async function truncate(...tables: string[]): Promise<void> {
    if (tables.length === 0) return;
    await db.raw(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
}

/** Close the pool at the end of an integration suite. */
export async function closeDb(): Promise<void> {
    await db.destroy();
}
