import type {Knex} from "knex";
import {db} from "../../../lib/knex/knex";
import type {Status} from "../../auth/enums";
import {UserStatusEventEntity} from "../entity/user-status-event.entity";
import type {NewStatusEventRow, StatusEventSource, UserStatusEventRow} from "../types";

/**
 * `user_status_events` repository — exported functions (not a class, §5), each taking an
 * optional `conn: Knex = db` so the append-only insert composes into the caller-owned
 * status transaction (ADR 0004). Never `SELECT *` (§7): the projection is explicit.
 */

const TABLE = "user_status_events";

/** Explicit projection for the append-only audit row (§7). */
export const STATUS_EVENT_COLUMNS = [
    "id",
    "user_id",
    "from_status",
    "to_status",
    "reason",
    "actor",
    "source",
    "created_at",
] as const;

function toEntity(row: UserStatusEventRow): UserStatusEventEntity {
    return new UserStatusEventEntity({
        id: Number(row.id),
        userId: Number(row.user_id),
        fromStatus: row.from_status as Status,
        toStatus: row.to_status as Status,
        reason: row.reason,
        actor: row.actor,
        source: row.source as StatusEventSource,
        createdAt: row.created_at,
    });
}

/** Append exactly one audit row for a status transition and return the persisted entity. */
export async function insertStatusEvent(row: NewStatusEventRow, conn: Knex = db): Promise<UserStatusEventEntity> {
    const [inserted] = await conn(TABLE).insert(row).returning([...STATUS_EVENT_COLUMNS]);
    return toEntity(inserted as UserStatusEventRow);
}
