import type {PaginationParams} from "./cursor-pagination";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const DEFAULT_SORT_BY = "created_at";

/**
 * Parses cursor-pagination query params (§9): cursor, limit (default 20, max
 * 100), sortBy (whitelisted; default created_at), sortOrder (default desc).
 */
export function parsePaginationQuery(
    query: Record<string, unknown>,
    allowedSortBy: string[] = [DEFAULT_SORT_BY],
): PaginationParams {
    const requestedSortBy = typeof query.sortBy === "string" ? query.sortBy : DEFAULT_SORT_BY;
    const sortBy = allowedSortBy.includes(requestedSortBy) ? requestedSortBy : DEFAULT_SORT_BY;

    const rawLimit = Number(query.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(MAX_LIMIT, Math.floor(rawLimit)) : DEFAULT_LIMIT;

    const sortOrder = query.sortOrder === "asc" ? "asc" : "desc";

    return {
        cursor: typeof query.cursor === "string" ? query.cursor : undefined,
        limit,
        sortBy,
        sortOrder,
    };
}
