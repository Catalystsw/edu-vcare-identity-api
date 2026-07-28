import type {Knex} from "knex";
import {db} from "../../../lib/knex/knex";
import {EmailVerificationEntity} from "../entity/email-verification.entity";
import type {EmailVerificationRow, NewEmailVerificationRow} from "../types";

/**
 * `email_verifications` repository — exported functions (§5). Backs register-time
 * issuance plus the verify (consume) / resend (re-issue) surfaces. Every function
 * takes `conn: Knex = db` so it composes into a caller-owned transaction; never
 * `SELECT *` (§7) — reads project the explicit `EMAIL_VERIFICATIONS_COLUMNS`. Only the
 * SHA-256 hash of the secret is stored (`token`); the raw token is never persisted.
 */

const TABLE = "email_verifications";

/** Explicit projection — never `SELECT *`. `token` holds only the SHA-256 hash. */
export const EMAIL_VERIFICATIONS_COLUMNS = [
    "id",
    "user_id",
    "token",
    "expires_at",
    "verified_at",
    "created_at",
] as const;

function toEntity(row: EmailVerificationRow): EmailVerificationEntity {
    return new EmailVerificationEntity({
        id: Number(row.id),
        userId: Number(row.user_id),
        token: row.token,
        expiresAt: row.expires_at,
        verifiedAt: row.verified_at,
        createdAt: row.created_at,
    });
}

/** Insert a single-use (hashed) verification token row. */
export async function insert(data: NewEmailVerificationRow, conn: Knex = db): Promise<void> {
    await conn(TABLE).insert(data);
}

/**
 * Find a verification by its token hash (verify path). When composed into a
 * transaction it locks the row `FOR UPDATE` so a concurrent consume of the same token
 * blocks until the first commits, then observes `verified_at` set → 410 (spec rule 6).
 * Uses `idx_email_verifications_token`.
 */
export async function findByTokenHash(
    tokenHash: string,
    conn: Knex = db,
): Promise<EmailVerificationEntity | null> {
    const query = conn(TABLE).select(...EMAIL_VERIFICATIONS_COLUMNS).where({token: tokenHash});
    if ((conn as Knex.Transaction).isTransaction) {
        query.forUpdate();
    }
    const row = await query.first();
    return row ? toEntity(row as EmailVerificationRow) : null;
}

/**
 * Consume a token: set `verified_at = NOW()` only if still outstanding. The
 * `WHERE verified_at IS NULL` guard makes a double-consume a no-op (0 rows). Returns
 * rows affected. PK lookup.
 */
export async function markVerified(id: number, conn: Knex = db): Promise<number> {
    return conn(TABLE)
        .where({id})
        .whereNull("verified_at")
        .update({verified_at: conn.fn.now()});
}

/**
 * Hard-delete a user's outstanding (`verified_at IS NULL`) tokens so a resend leaves
 * exactly one live token (decision 1 — these are ephemeral secrets with no audit
 * requirement). Returns rows deleted. Uses `idx_email_verifications_user_id`.
 */
export async function deleteOutstandingForUser(userId: number, conn: Knex = db): Promise<number> {
    return conn(TABLE)
        .where({user_id: userId})
        .whereNull("verified_at")
        .del();
}
