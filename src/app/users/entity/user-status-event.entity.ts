import type {Status} from "../../auth/enums";
import type {StatusEventSource} from "../types";

/**
 * Plain domain entity for a `user_status_events` row. No decorators, no DB knowledge,
 * no framework imports (§5). The repository maps rows to this; it is append-only audit
 * data and is never returned to a client directly.
 */
export class UserStatusEventEntity {
    id!: number;
    userId!: number;
    fromStatus!: Status;
    toStatus!: Status;
    reason!: string | null;
    actor!: string;
    source!: StatusEventSource;
    createdAt!: Date;

    constructor(data: Partial<UserStatusEventEntity>) {
        Object.assign(this, data);
    }
}
