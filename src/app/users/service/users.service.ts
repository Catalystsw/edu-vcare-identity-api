import {injectable} from "tsyringe";
import type {Knex} from "knex";
import {db} from "../../../lib/knex/knex";
import type {PaginationParams, PaginationMeta} from "../../../lib/http/pagination/cursor-pagination";
import {encodeKeysetCursor, decodeKeysetCursor} from "../../../lib/http/pagination/keyset-cursor";
import {AppError} from "../../../lib/error/AppError";
import {ForbiddenError} from "../../../lib/auth/errors";
import type {AuthUser} from "../../../lib/types/express";
import type {UserEntity} from "../../auth/entity/user.entity";
import * as userRepository from "../../auth/repository/user.repository";
import {UserNotFoundError} from "../errors";

/**
 * UsersService — the admin read surface over the `users` table (the `users` module
 * co-owns admin reads/writes of `users` alongside `auth`'s self-service reads, spec §1).
 * `listUsers` is admin-gated at the route (`restrictTo('admin')`); `getById` resolves
 * owner-or-admin SERVER-SIDE from the verified JWT (§14), never from client input, and
 * decides authorization BEFORE existence is revealed so ids are not enumerable.
 */
@injectable()
export class UsersService {
    /**
     * Keyset page of LIVE users (spec §4.4). The repository fetches `limit + 1` rows on the
     * composite `(created_at, id)` keyset; here we slice to `limit`, compute `hasMore`, and
     * encode the opaque `nextCursor` from the last KEPT row so the boundary is stable even
     * across rows sharing a `created_at`. No authz (the route enforces admin).
     */
    async listUsers(params: PaginationParams, conn: Knex = db): Promise<{data: UserEntity[]; meta: PaginationMeta}> {
        // A present-but-undecodable cursor is a malformed request → 400 BEFORE the DB read,
        // never silently treated as the first page (which would hide client bugs) and never
        // bound verbatim into the keyset predicate (a Postgres cast 500). An absent cursor is
        // the first page and is fine.
        if (params.cursor !== undefined && decodeKeysetCursor(params.cursor) === null) {
            throw new AppError("Invalid cursor", 400, "ValidationError");
        }

        const rows = await userRepository.listUsers(params, conn);

        const hasMore = rows.length > params.limit;
        const kept = hasMore ? rows.slice(0, params.limit) : rows;
        const data = kept.map((row) => row.entity);

        let nextCursor: string | null = null;
        if (hasMore && kept.length > 0) {
            const last = kept[kept.length - 1];
            // Encode from the RAW full-precision `created_at` string (microseconds), never
            // `entity.createdAt` (a ms-truncated JS Date), so the boundary never skips a row
            // that shares the same millisecond but a different microsecond (§4.4).
            nextCursor = encodeKeysetCursor(last.createdAtCursor, last.entity.id);
        }

        return {data, meta: {nextCursor, hasMore, count: data.length}};
    }

    /**
     * Owner-or-admin get (spec §4.2). Ownership (`caller.userId === targetId`) is resolved
     * from the verified JWT; an owner reads their own row (404 only if the row is gone). An
     * admin may read any target (404 if no live row). Anyone else → 403, decided BEFORE the
     * existence read so a stranger cannot enumerate ids.
     */
    async getById(caller: AuthUser, targetId: number, conn: Knex = db): Promise<UserEntity> {
        const isOwner = Number(caller.userId) === targetId;
        if (!isOwner && caller.role !== "admin") {
            throw ForbiddenError;
        }

        const user = await userRepository.findById(targetId, conn);
        if (!user) {
            throw UserNotFoundError;
        }
        return user;
    }
}
