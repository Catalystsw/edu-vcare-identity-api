import type {Knex} from "knex";

/**
 * Run `work` inside a service-owned transaction: open → commit, rollback on throw (§8).
 *
 * This is the ONE canonical transaction wrapper for the service layer. Services decide
 * *when* to open a transaction (and compose an existing `conn` when one is passed down),
 * but must NOT hand-roll `db.transaction()` + commit/rollback or copy a private
 * `inTransaction` into each service — call this helper instead.
 *
 * Composition pattern in a service method that takes an optional `conn`:
 *   return conn ? this.doWork(conn) : withTransaction(this.db, (trx) => this.doWork(trx));
 *
 * NOTE: this helper commits only on a clean return and rolls back on ANY throw. A flow that
 * must COMMIT and THEN throw (e.g. sessions' refresh-reuse detection, which persists the
 * family revocation before surfacing a 401) cannot use this helper and manages its own
 * transaction explicitly — that is the one documented exception.
 */
export async function withTransaction<T>(
    db: Knex,
    work: (trx: Knex.Transaction) => Promise<T>,
): Promise<T> {
    const trx = await db.transaction();
    try {
        const result = await work(trx);
        await trx.commit();
        return result;
    } catch (err) {
        await trx.rollback();
        throw err;
    }
}
