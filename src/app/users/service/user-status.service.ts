import {injectable, inject} from "tsyringe";
import type {Knex} from "knex";
import {TOKENS} from "../../../lib/di/tokens";
import {db} from "../../../lib/knex/knex";
import {withTransaction} from "../../../lib/knex/transaction";
import {UserEntity} from "../../auth/entity/user.entity";
import {Status} from "../../auth/enums";
import {UserReaderService} from "../../auth/service/user-reader.service";
import * as userRepository from "../../auth/repository/user.repository";
import {SessionService} from "../../sessions/service/session.service";
import * as statusEventRepository from "../repository/user-status-event.repository";
import {UserNotFoundError, InvalidStatusTransitionError} from "../errors";
import type {StatusEventSource} from "../types";

/**
 * UserStatusService — the single all-or-nothing account-status transition seam (spec
 * §4.1). It is consumed by BOTH this module's admin `PATCH /users/:id/status`
 * (`source='public'`, `actor`=admin public_id) and module 6's
 * `PATCH /internal/users/:id/status` (`source='internal'`, `actor='care-service'`),
 * so the status flip + (on `→suspended`) revoke-all + one audit-row insert always share
 * one correct implementation (Integration Cases 1 & 3). `actor`/`source` are parameters
 * resolved by the CALLER server-side — never read from client input.
 *
 * The service OWNS the transaction (§8): it runs the flip + revoke + audit row through
 * the shared `withTransaction(conn, …)` helper (open → commit, rollback on throw), passing
 * the `trx` into every repo/seam — all-or-nothing. Because every collaborator takes
 * `conn: Knex`, module 6 can call
 * `changeStatus(..., conn)` inside its own service-token-guarded flow with identical
 * semantics.
 */
@injectable()
export class UserStatusService {
    constructor(
        @inject(TOKENS.SessionService) private readonly sessions: SessionService,
        @inject(TOKENS.UserReaderService) private readonly userReader: UserReaderService,
    ) {}

    async changeStatus(
        targetId: number,
        toStatus: Status,
        reason: string | null,
        actor: string,
        source: StatusEventSource,
        conn: Knex = db,
    ): Promise<UserEntity> {
        // The ENTIRE read → validate → flip → (revoke) → audit sequence runs in ONE
        // transaction, and the target is read `FOR UPDATE` INSIDE it. Reading + validating the
        // status OUTSIDE the trx (as before) let two concurrent transitions both observe
        // `pending`, both pass the no-op guard, and both write `from_status=pending` — the row
        // lock now serializes them: the loser re-reads the ALREADY-transitioned status under the
        // lock and correctly takes the 404/no-op path. `withTransaction` opens the trx FROM
        // `conn` (module 6 may pass its own), commits on clean return, rolls back on any throw.
        return withTransaction(conn, async (trx) => {
            // 1. Load the LIVE target UNDER A ROW LOCK; missing/soft-deleted → 404 (rollback).
            const target = await this.userReader.findActiveByIdForUpdate(targetId, trx);
            if (!target) {
                throw UserNotFoundError;
            }

            // 2. No-op guard under the lock — a same-status "transition" is not an event: 400.
            //    Because the read is locked, a concurrent identical transition can no longer
            //    slip past this check (it blocks, then re-reads the new status here).
            if (target.status === toStatus) {
                throw InvalidStatusTransitionError;
            }

            // 3. Flip status → (if suspended) revoke ALL sessions → one audit row.
            await userRepository.updateStatus(targetId, toStatus, trx);

            if (toStatus === Status.Suspended) {
                // Security half of Integration Case 3 (ADR 0002): kill every live refresh
                // token in the SAME trx as the flip — it must not half-apply.
                await this.sessions.revokeAllForUser(targetId, trx);
            }

            await statusEventRepository.insertStatusEvent(
                {
                    user_id: targetId,
                    from_status: target.status,
                    to_status: toStatus,
                    reason,
                    actor,
                    source,
                },
                trx,
            );

            // 4. Return the post-transition entity for the controller to map via UserResponseDto.
            return new UserEntity({...target, status: toStatus, updatedAt: new Date()});
        });
    }
}
