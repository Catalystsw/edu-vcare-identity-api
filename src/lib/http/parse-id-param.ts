import {AppError} from "../error/AppError";

/** Canonical positive decimal: a leading non-zero digit, no sign/whitespace/exponent/hex. */
const CANONICAL_POSITIVE_INT = /^[1-9][0-9]*$/;

/**
 * Parse a numeric `:id` path param to a positive integer (contracts type ids as
 * `integer, minimum 1`). A non-numeric / `< 1` id is a malformed request → `400
 * ValidationError` BEFORE any DB read, so a route like `GET /users/abc/sessions` never
 * reaches `id = 'NaN'::bigint` (a Postgres cast error that would otherwise surface as a
 * `500`). The `ValidationError` code keeps the error envelope/code consistent with the
 * rest of the platform (§15).
 *
 * ONLY a canonical positive decimal string is accepted. `Number()` alone would coerce
 * `'1e3'`, `'0x10'`, `' 42 '` (whitespace) and even round values beyond
 * `Number.MAX_SAFE_INTEGER` to a silently-wrong integer, so the raw string is matched
 * against `/^[1-9][0-9]*$/` first, then range-checked against `Number.MAX_SAFE_INTEGER`.
 */
export function parseIdParam(raw: string | string[] | undefined): number {
    if (typeof raw !== "string" || !CANONICAL_POSITIVE_INT.test(raw)) {
        throw new AppError("Invalid id", 400, "ValidationError");
    }
    const id = Number(raw);
    if (!Number.isSafeInteger(id)) {
        // A canonical-but-huge id (> 2^53-1) cannot be represented exactly → reject.
        throw new AppError("Invalid id", 400, "ValidationError");
    }
    return id;
}
