import type {Response} from "express";
import type {PaginationMeta} from "./pagination/cursor-pagination";

export interface ApiSuccess<T = unknown> {
    success: true;
    data: T;
    meta?: unknown;
}

/**
 * Success envelope (§15): { success:true, data, meta? }.
 */
export function sendSuccess<T>(res: Response, data: T, statusCode = 200, meta?: unknown): void {
    const body: ApiSuccess<T> = {success: true, data};
    if (meta !== undefined) body.meta = meta;
    res.status(statusCode).json(body);
}

/**
 * Paginated success envelope — data array plus cursor pagination meta (§9).
 */
export function sendPaginated<T>(res: Response, data: T[], meta: PaginationMeta, statusCode = 200): void {
    res.status(statusCode).json({success: true, data, meta});
}
