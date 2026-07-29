import type {Knex} from "knex";
import {db} from "../../../lib/knex/knex";
import {decodeKeysetCursor} from "../../../lib/http/pagination/keyset-cursor";
import type {PaginationParams} from "../../../lib/http/pagination/cursor-pagination";
import {UserEntity} from "../entity/user.entity";
import type {Role, Status} from "../enums";
import type {ListUsersRow, NewUserRow, UpdateUserRow, UserLookupOptions, UserRow} from "../types";

/**
 * `users` repository — exported functions (not a class, §5). Every function takes
 * an optional `conn: Knex = db` so it composes into a caller-owned transaction.
 * Never `SELECT *` (§7): reads project the explicit `USERS_COLUMNS`.
 */

const TABLE = "users";

/** Explicit projection — includes password_hash for the login credential check; response DTOs strip it. */
export const USERS_COLUMNS = [
    "id",
    "public_id",
    "email",
    "phone",
    "password_hash",
    "full_name",
    "avatar_url",
    "role",
    "status",
    "email_verified_at",
    "timezone",
    "locale",
    "created_at",
    "updated_at",
    "deleted_at",
] as const;

function toEntity(row: UserRow): UserEntity {
    return new UserEntity({
        id: Number(row.id),
        publicId: row.public_id,
        email: row.email,
        phone: row.phone,
        passwordHash: row.password_hash,
        fullName: row.full_name,
        avatarUrl: row.avatar_url,
        role: row.role as Role,
        status: row.status as Status,
        emailVerifiedAt: row.email_verified_at,
        timezone: row.timezone,
        locale: row.locale,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        deletedAt: row.deleted_at,
    });
}

/** Insert a new user and return the persisted entity. */
export async function insert(data: NewUserRow, conn: Knex = db): Promise<UserEntity> {
    const [row] = await conn(TABLE).insert(data).returning([...USERS_COLUMNS]);
    return toEntity(row as UserRow);
}

/**
 * Find a LIVE user by email (login path). Includes password_hash for verification.
 * Email is matched case-insensitively by normalizing to lower-case, matching how
 * accounts are stored on register, so `Sam@x.com` and `sam@x.com` resolve identically.
 */
export async function findByEmail(email: string, conn: Knex = db): Promise<UserEntity | null> {
    const row = await conn(TABLE)
        .select(...USERS_COLUMNS)
        .where({email: email.toLowerCase()})
        .whereNull("deleted_at")
        .first();
    return row ? toEntity(row as UserRow) : null;
}

/**
 * Find a LIVE user by internal id. Pass `{forUpdate:true}` (inside a transaction) to take a
 * row lock (`SELECT … FOR UPDATE`) so a status transition reads + validates the CURRENT row
 * under the lock — two concurrent transitions then serialize instead of both seeing `pending`.
 */
export async function findById(
    id: number,
    conn: Knex = db,
    options: UserLookupOptions = {},
): Promise<UserEntity | null> {
    const query = conn(TABLE).select(...USERS_COLUMNS).where({id}).whereNull("deleted_at");
    if (options.forUpdate) {
        query.forUpdate();
    }
    const row = await query.first();
    return row ? toEntity(row as UserRow) : null;
}

/**
 * Batch-hydrate LIVE users by internal id (Integration Case 2, spec §5.1). ONE
 * index-backed `WHERE id IN (?) AND deleted_at IS NULL` read (via `.whereIn`) — never
 * one query per id (no N+1, §16); missing/soft-deleted ids are simply absent from the
 * result. Never `SELECT *` (§7): projects `USERS_COLUMNS`. Order is not guaranteed; the
 * caller keys by `id`. The query DTO guarantees a non-empty, ≤100 `ids` array upstream.
 */
export async function findByIds(ids: number[], conn: Knex = db): Promise<UserEntity[]> {
    const rows = await conn(TABLE)
        .select(...USERS_COLUMNS)
        .whereIn("id", ids)
        .whereNull("deleted_at");
    return rows.map((row) => toEntity(row as UserRow));
}

/**
 * Mark a LIVE user's email as verified — sets `email_verified_at = NOW()` (and bumps
 * `updated_at`) only if not already verified. The `email_verified_at IS NULL` guard
 * makes a repeat call a no-op (0 rows); `status` is never touched (§13 rule 4).
 * Returns rows affected. PK lookup.
 */
export async function markEmailVerified(id: number, conn: Knex = db): Promise<number> {
    return conn(TABLE)
        .where({id})
        .whereNull("email_verified_at")
        .whereNull("deleted_at")
        .update({email_verified_at: conn.fn.now(), updated_at: conn.fn.now()});
}

/**
 * Set a LIVE user's `password_hash` (and bump `updated_at`) — the write seam behind
 * password reset/change. Only argon2 hashes are ever passed in (§13.1); the plaintext
 * never reaches this layer. Returns rows affected. PK lookup, `deleted_at IS NULL` guard.
 */
export async function setPasswordHash(id: number, hash: string, conn: Knex = db): Promise<number> {
    return conn(TABLE)
        .where({id})
        .whereNull("deleted_at")
        .update({password_hash: hash, updated_at: conn.fn.now()});
}

/**
 * Full-precision (microsecond) render of `created_at` for the keyset cursor. The `pg`
 * driver parses `TIMESTAMPTZ` into a JS `Date` (millisecond precision only); `to_char`
 * with the `US` token keeps the microseconds so the cursor never truncates the boundary
 * (see `lib/http/pagination/keyset-cursor.ts`). The string reparses to the exact instant.
 */
const CREATED_AT_CURSOR_SQL = `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at_cursor`;

/**
 * Admin list of LIVE users (`WHERE deleted_at IS NULL`), keyset-paginated on the
 * composite `(created_at, id)` for a STABLE page boundary even when rows share a
 * `created_at` (spec §4.4). Fetches `limit + 1` rows so the SERVICE can compute
 * `hasMore`/`nextCursor`. Never `SELECT *` (§7): projects `USERS_COLUMNS` plus the raw
 * `created_at_cursor` (full micro precision) the service encodes into the opaque cursor.
 * The row-wise comparison `(created_at, id) <op> (cursor.created_at, cursor.id)` maps a
 * `desc` sort to `<` and `asc` to `>` and binds the raw cursor string verbatim, so no
 * microsecond is lost at a page boundary; a malformed cursor is ignored (first page).
 */
export async function listUsers(params: PaginationParams, conn: Knex = db): Promise<ListUsersRow[]> {
    const dir = params.sortOrder === "asc" ? "asc" : "desc";
    const op = dir === "asc" ? ">" : "<";

    let query = conn(TABLE)
        .select(...USERS_COLUMNS)
        .select(conn.raw(CREATED_AT_CURSOR_SQL))
        .whereNull("deleted_at");
    if (params.cursor) {
        const decoded = decodeKeysetCursor(params.cursor);
        if (decoded) {
            query = query.whereRaw(`(created_at, id) ${op} (?, ?)`, [decoded.createdAt, decoded.id]);
        }
    }

    const rows = (await query.orderBy("created_at", dir).orderBy("id", dir).limit(params.limit + 1)) as Array<
        UserRow & {created_at_cursor: string}
    >;
    return rows.map((row) => ({entity: toEntity(row), createdAtCursor: row.created_at_cursor}));
}

/**
 * Set a LIVE user's account `status` (and bump `updated_at`) — the write seam behind the
 * admin/internal status transition. Returns rows affected; a soft-deleted/absent `id`
 * matches 0 rows (the service loads the target first, so a 0 here means a concurrent
 * delete). PK lookup, `deleted_at IS NULL` guard.
 */
export async function updateStatus(id: number, toStatus: Status, conn: Knex = db): Promise<number> {
    return conn(TABLE)
        .where({id})
        .whereNull("deleted_at")
        .update({status: toStatus, updated_at: conn.fn.now()});
}

/** Partial update of a LIVE user; always bumps `updated_at`. Returns the updated entity or null. */
export async function updateById(id: number, patch: UpdateUserRow, conn: Knex = db): Promise<UserEntity | null> {
    const [row] = await conn(TABLE)
        .where({id})
        .whereNull("deleted_at")
        .update({...patch, updated_at: conn.fn.now()})
        .returning([...USERS_COLUMNS]);
    return row ? toEntity(row as UserRow) : null;
}
