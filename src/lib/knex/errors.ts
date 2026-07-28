/**
 * Map low-level pg errors to a boolean the service layer can branch on without
 * importing pg internals. `23505` is Postgres' unique_violation SQLSTATE — used to
 * catch a concurrent duplicate-email insert and re-map it to a 409 (§4 rule 4).
 */
export function isUniqueViolation(err: unknown): boolean {
    return (
        typeof err === "object" &&
        err !== null &&
        (err as {code?: string}).code === "23505"
    );
}
