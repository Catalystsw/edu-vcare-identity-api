/**
 * Composite `(created_at, id)` keyset cursor codec (§9, spec §4.4). A single-column
 * cursor cannot express the `id` tiebreak needed for a STABLE page boundary when two rows
 * share the same `created_at`, so lists that key on `(created_at, id)` encode/decode their
 * opaque cursor here. The wire form is an opaque base64url string of `<created_at>|id`;
 * callers never parse it.
 *
 * `created_at` is carried as the RAW, full-precision DB timestamp string (microseconds),
 * NOT a JS `Date`. A JS `Date` is only millisecond-precise, but the column is
 * microsecond-precise `TIMESTAMPTZ`; truncating to ms would let two rows in the same
 * millisecond but different microseconds be silently SKIPPED at a page boundary. The repo
 * selects this raw string (`to_char(created_at … 'US')`) and binds it verbatim in the
 * keyset `WHERE (created_at, id) < (?, ?)`, so the cursor round-trips to the exact instant.
 */

export interface KeysetCursor {
    createdAt: string; // raw full-precision (microsecond) timestamp string, bound verbatim
    id: number;
}

/**
 * Encode the last returned row's `(created_at, id)` into an opaque cursor string.
 * `createdAt` MUST be the raw full-precision DB timestamp string (microseconds), so the
 * boundary is not truncated to millisecond precision.
 */
export function encodeKeysetCursor(createdAt: string, id: number): string {
    return Buffer.from(`${createdAt}|${id}`, "utf8").toString("base64url");
}

/** Decode an opaque cursor back to `(createdAt, id)`, or null if it is malformed. */
export function decodeKeysetCursor(cursor: string): KeysetCursor | null {
    try {
        const decoded = Buffer.from(cursor, "base64url").toString("utf8");
        const sep = decoded.lastIndexOf("|");
        if (sep === -1) return null;
        const createdAt = decoded.slice(0, sep);
        const id = Number(decoded.slice(sep + 1));
        if (!createdAt || !Number.isInteger(id) || id <= 0) return null;
        return {createdAt, id};
    } catch {
        return null;
    }
}
