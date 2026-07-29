import type {Status} from "../auth/enums";

/**
 * Module type aliases (§6 — no inline types in service/controller/repository files).
 * Which surface drove a status transition; matches the `source` CHECK constraint and
 * the `user_status_events.source` column.
 */
export type StatusEventSource = "public" | "internal";

/** snake_case row the status-event repository inserts (the service adds nothing else). */
export interface NewStatusEventRow {
    user_id: number;
    from_status: Status;
    to_status: Status;
    reason: string | null;
    actor: string;
    source: StatusEventSource;
}

/** Raw `user_status_events` row shape returned by the query builder (repository-internal). */
export interface UserStatusEventRow {
    id: string | number;
    user_id: string | number;
    from_status: string;
    to_status: string;
    reason: string | null;
    actor: string;
    source: string;
    created_at: Date;
}
