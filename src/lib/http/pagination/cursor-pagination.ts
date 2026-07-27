import type {Knex} from "knex";

export interface PaginationParams {
    cursor?: string;
    limit: number;
    sortBy: string;
    sortOrder: "asc" | "desc";
}

export interface PaginationMeta {
    nextCursor: string | null;
    hasMore: boolean;
    count: number;
}

function camelToSnake(str: string): string {
    return str.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

/**
 * Applies keyset (cursor) pagination to a knex query. Fetches limit + 1 rows so
 * the caller can compute `hasMore` (see buildPaginationResult).
 */
export function applyCursorPagination(query: Knex.QueryBuilder, params: PaginationParams): Knex.QueryBuilder {
    if (!params.sortBy) {
        return query;
    }
    const dbColumn = camelToSnake(params.sortBy);
    if (params.cursor) {
        const op = params.sortOrder === "asc" ? ">" : "<";
        query = query.where(dbColumn, op, params.cursor);
    }
    return query.orderBy(dbColumn, params.sortOrder).limit(params.limit + 1);
}

export function buildPaginationResult<T extends Record<string, unknown>>(
    rows: T[],
    limit: number,
    sortBy: string,
): {data: T[]; meta: PaginationMeta} {
    const hasMore = rows.length > limit;
    const data = hasMore ? rows.slice(0, limit) : rows;

    let nextCursor: string | null = null;
    if (hasMore && data.length > 0) {
        const lastItem = data[data.length - 1];
        const cursorValue = lastItem[sortBy];
        nextCursor = cursorValue != null ? String(cursorValue) : null;
    }

    return {
        data,
        meta: {
            nextCursor,
            hasMore,
            count: data.length,
        },
    };
}
