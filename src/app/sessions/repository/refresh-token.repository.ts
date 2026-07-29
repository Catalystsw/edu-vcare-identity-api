import type {Knex} from "knex";
import {db} from "../../../lib/knex/knex";
import {SessionEntity} from "../entity/session.entity";
import type {NewRefreshTokenRow, RefreshTokenRow, RefreshTokenLookupOptions} from "../types";

/**
 * `refresh_tokens` repository — exported functions (§5). Backs rotation, reuse
 * detection, and the session list/revoke surfaces. Every function takes
 * `conn: Knex = db` so it composes into a caller-owned transaction; never `SELECT *`
 * (§7) — reads project the explicit `REFRESH_TOKEN_COLUMNS`. The raw refresh token
 * is never stored: only its SHA-256 `token_hash`, mapped to the entity for the
 * service-side `isCurrent` comparison and never exposed on the wire.
 */

const TABLE = "refresh_tokens";

/** Explicit projection — never `SELECT *`. `token_hash`/`family_id` are internal-only. */
export const REFRESH_TOKEN_COLUMNS = [
    "id",
    "public_id",
    "user_id",
    "token_hash",
    "family_id",
    "expires_at",
    "revoked_at",
    "device_info",
    "created_at",
] as const;

function toEntity(row: RefreshTokenRow): SessionEntity {
    return new SessionEntity({
        id: Number(row.id),
        publicId: row.public_id,
        userId: Number(row.user_id),
        tokenHash: row.token_hash,
        familyId: row.family_id,
        expiresAt: row.expires_at,
        revokedAt: row.revoked_at,
        deviceInfo: row.device_info,
        createdAt: row.created_at,
    });
}

/** Insert a new refresh-token row (only the hash is stored, plus its family_id). */
export async function insert(data: NewRefreshTokenRow, conn: Knex = db): Promise<void> {
    await conn(TABLE).insert(data);
}

/**
 * Take a per-user transaction-scoped advisory lock (`pg_advisory_xact_lock(userId)`), held
 * until the surrounding transaction ends. `rotate` and the bulk-revoke methods both acquire
 * it so a concurrent rotation cannot insert a child token that a suspension / password-reset
 * bulk UPDATE misses (which would leave a live refresh token alive after suspension). MUST be
 * called INSIDE a transaction, or the lock is released immediately and serves no purpose.
 */
export async function acquireUserLock(userId: number, conn: Knex): Promise<void> {
    await conn.raw("SELECT pg_advisory_xact_lock(?)", [userId]);
}

/**
 * Find the row for a presented refresh token by its hash (rotation / logout). Returns
 * the row regardless of revoked/expired state so the service can run reuse and expiry
 * checks (§4.1). Uses `idx_refresh_tokens_token_hash`. Pass `{forUpdate:true}` (inside a
 * transaction) to take a row lock so concurrent refreshes of the same token serialize.
 */
export async function findByHash(
    tokenHash: string,
    conn: Knex = db,
    options: RefreshTokenLookupOptions = {},
): Promise<SessionEntity | null> {
    const query = conn(TABLE).select(...REFRESH_TOKEN_COLUMNS).where({token_hash: tokenHash});
    if (options.forUpdate) {
        query.forUpdate();
    }
    const row = await query.first();
    return row ? toEntity(row as RefreshTokenRow) : null;
}

/**
 * Revoke the still-live token whose hash matches (logout). Idempotent: returns the
 * number of rows revoked (0 if the token was missing or already revoked). Other
 * sessions are untouched (§4 rule 8). Uses `idx_refresh_tokens_token_hash`.
 */
export async function revokeByTokenHash(tokenHash: string, conn: Knex = db): Promise<number> {
    return conn(TABLE)
        .where({token_hash: tokenHash})
        .whereNull("revoked_at")
        .update({revoked_at: conn.fn.now()});
}

/**
 * Revoke exactly the row identified by internal id, if still live (rotation revokes
 * the presented token). Returns rows affected. PK lookup.
 */
export async function revokeById(id: number, conn: Knex = db): Promise<number> {
    return conn(TABLE)
        .where({id})
        .whereNull("revoked_at")
        .update({revoked_at: conn.fn.now()});
}

/**
 * Revoke every still-live token in a family (reuse detection → kill the whole chain,
 * ADR 0002). Returns rows affected. Uses `idx_refresh_tokens_family_id`.
 */
export async function revokeFamily(familyId: string, conn: Knex = db): Promise<number> {
    return conn(TABLE)
        .where({family_id: familyId})
        .whereNull("revoked_at")
        .update({revoked_at: conn.fn.now()});
}

/**
 * Revoke every still-live token for a user ("log out everywhere" / suspension /
 * password change). Idempotent: returns rows affected (0 on a second call). Uses
 * `idx_refresh_tokens_user_id`.
 */
export async function revokeAllForUser(userId: number, conn: Knex = db): Promise<number> {
    return conn(TABLE)
        .where({user_id: userId})
        .whereNull("revoked_at")
        .update({revoked_at: conn.fn.now()});
}

/**
 * Revoke every still-live token for a user EXCEPT the one whose hash matches
 * `keepTokenHash` (password change: kick every OTHER device, keep the caller's own
 * session, ADR 0002). Idempotent: returns rows affected. Uses `idx_refresh_tokens_user_id`.
 */
export async function revokeAllExcept(
    userId: number,
    keepTokenHash: string,
    conn: Knex = db,
): Promise<number> {
    return conn(TABLE)
        .where({user_id: userId})
        .whereNull("revoked_at")
        .whereNot({token_hash: keepTokenHash})
        .update({revoked_at: conn.fn.now()});
}

/**
 * List a user's ACTIVE sessions (`revoked_at IS NULL AND expires_at > NOW()`), newest
 * first. Uses `idx_refresh_tokens_user_id`. The service resolves the `isCurrent` flag.
 */
export async function listActiveForUser(userId: number, conn: Knex = db): Promise<SessionEntity[]> {
    const rows = await conn(TABLE)
        .select(...REFRESH_TOKEN_COLUMNS)
        .where({user_id: userId})
        .whereNull("revoked_at")
        .where("expires_at", ">", conn.fn.now())
        .orderBy("created_at", "desc");
    return (rows as RefreshTokenRow[]).map(toEntity);
}
