/**
 * Cursor-pagination shared types (§9). The keyset query path lives in
 * `keyset-cursor.ts`; the single-column apply/build helpers that once lived here were
 * unused (dead code with an injection-adjacent dynamic column) and were removed. These
 * two types remain the shared vocabulary for pagination params/meta across the service.
 */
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
