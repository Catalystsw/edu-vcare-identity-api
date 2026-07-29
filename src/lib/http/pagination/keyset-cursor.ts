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

/**
 * The EXACT wire shape `encodeKeysetCursor` emits — the microsecond UTC render produced by
 * the repo's `to_char(created_at … 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`, e.g.
 * `2026-07-28T12:34:56.123456Z`. A decoded `createdAt` that does not match this is bound
 * verbatim into `WHERE (created_at, id) < (?, ?)` and makes Postgres raise a cast error
 * (surfacing as a 500), so anything else is rejected as malformed here.
 */
const CURSOR_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** Decode an opaque cursor back to `(createdAt, id)`, or null if it is malformed. */
export function decodeKeysetCursor(cursor: string): KeysetCursor | null {
    try {
        const decoded = Buffer.from(cursor, "base64url").toString("utf8");
        const sep = decoded.lastIndexOf("|");
        if (sep === -1) return null;
        const createdAt = decoded.slice(0, sep);
        const id = Number(decoded.slice(sep + 1));
        if (!Number.isInteger(id) || id <= 0) return null;
        // The timestamp must be exactly the generated format AND a real calendar instant —
        // otherwise a hand-forged cursor like `not-a-timestamp|1` reaches Postgres and 500s.
        if (!CURSOR_TIMESTAMP.test(createdAt) || Number.isNaN(Date.parse(createdAt))) return null;
        return {createdAt, id};
    } catch {
        return null;
    }
}
