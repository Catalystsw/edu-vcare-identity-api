import {AppError} from "../error/AppError";

/**
 * Parse a numeric `:id` path param to a positive integer (contracts type ids as
 * `integer, minimum 1`). A non-numeric / `< 1` id is a malformed request → `400
 * ValidationError` BEFORE any DB read, so a route like `GET /users/abc/sessions` never
 * reaches `id = 'NaN'::bigint` (a Postgres cast error that would otherwise surface as a
 * `500`). The `ValidationError` code keeps the error envelope/code consistent with the
 * rest of the platform (§15).
 */
export function parseIdParam(raw: string | string[] | undefined): number {
    const id = Number(raw);
    if (!Number.isInteger(id) || id < 1) {
        throw new AppError("Invalid id", 400, "ValidationError");
    }
    return id;
}
