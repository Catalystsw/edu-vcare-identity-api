import type {Knex} from "knex";
import {db} from "../../../lib/knex/knex";
import {PasswordResetEntity} from "../entity/password-reset.entity";
import type {NewPasswordResetRow, PasswordResetRow} from "../types";

/**
 * `password_resets` repository — exported functions (§5). Backs the forgot (invalidate +
 * issue) and reset (consume) surfaces. Every function takes `conn: Knex = db` so it
 * composes into a caller-owned transaction; never `SELECT *` (§7) — reads project the
 * explicit `PASSWORD_RESETS_COLUMNS`. Only the SHA-256 hash of the secret is stored
 * (`token`); the raw token is never persisted.
 */

const TABLE = "password_resets";

/** Explicit projection — never `SELECT *`. `token` holds only the SHA-256 hash. */
export const PASSWORD_RESETS_COLUMNS = [
    "id",
    "user_id",
    "token",
    "expires_at",
    "used_at",
    "created_at",
] as const;

function toEntity(row: PasswordResetRow): PasswordResetEntity {
    return new PasswordResetEntity({
        id: Number(row.id),
        userId: Number(row.user_id),
        token: row.token,
        expiresAt: row.expires_at,
        usedAt: row.used_at,
        createdAt: row.created_at,
    });
}

/** Insert a single-use (hashed) password-reset token row. */
export async function insert(data: NewPasswordResetRow, conn: Knex = db): Promise<void> {
    await conn(TABLE).insert(data);
}

/**
 * Find a reset by its token hash (reset path). When composed into a transaction it locks
 * the row `FOR UPDATE` so a concurrent consume of the same token blocks until the first
 * commits, then observes `used_at` set → 410 (spec rule 13). Uses `idx_password_resets_token`.
 */
export async function findByTokenHash(
    tokenHash: string,
    conn: Knex = db,
): Promise<PasswordResetEntity | null> {
    const query = conn(TABLE).select(...PASSWORD_RESETS_COLUMNS).where({token: tokenHash});
    if ((conn as Knex.Transaction).isTransaction) {
        query.forUpdate();
    }
    const row = await query.first();
    return row ? toEntity(row as PasswordResetRow) : null;
}

/**
 * Consume a token: set `used_at = NOW()` only if still outstanding. The
 * `WHERE used_at IS NULL` guard makes a double-consume a no-op (0 rows) — single-use even
 * under a race behind the row lock. Returns rows affected. PK lookup.
 */
export async function markUsed(id: number, conn: Knex = db): Promise<number> {
    return conn(TABLE)
        .where({id})
        .whereNull("used_at")
        .update({used_at: conn.fn.now()});
}

/**
 * Hard-delete a user's outstanding (`used_at IS NULL`) reset tokens so a fresh forgot
 * leaves exactly one live token (decision 5 — ephemeral secrets, no audit requirement).
 * Returns rows deleted. Uses `idx_password_resets_user_id`.
 */
export async function deleteOutstandingForUser(userId: number, conn: Knex = db): Promise<number> {
    return conn(TABLE)
        .where({user_id: userId})
        .whereNull("used_at")
        .del();
}
