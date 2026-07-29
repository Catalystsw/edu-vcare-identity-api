import {injectable, inject} from "tsyringe";
import {TOKENS} from "../../../lib/di/tokens";
import {UserEntity} from "../../auth/entity/user.entity";
import type {Status} from "../../auth/enums";
import * as userRepository from "../../auth/repository/user.repository";
import {UserStatusService} from "../../users/service/user-status.service";

/**
 * InternalUsersService — the two service-only user operations behind `/internal/users`
 * (spec §4.3/§4.4). It owns NO new table: batch reads go through the existing `users`
 * repository (`findByIds`) and every status write DELEGATES to module 5's
 * `UserStatusService.changeStatus`, so the flip + (on suspend) revoke-all + audit-row
 * logic lives in exactly one place (Integration Cases 1 & 3).
 */
@injectable()
export class InternalUsersService {
    constructor(
        @inject(TOKENS.UserStatusService) private readonly userStatus: UserStatusService,
    ) {}

    /**
     * Batch-hydrate (Case 2). ONE `findByIds` regardless of id count (no N+1, §16);
     * missing/soft-deleted ids are absent, no 404 for a partial batch (degrade-tolerant).
     * Authorization is enforced by the route's `requireScope('internal.users:read')`.
     */
    async hydrate(ids: number[]): Promise<UserEntity[]> {
        return userRepository.findByIds(ids);
    }

    /**
     * Set a user's status (Cases 1 & 3). Delegates to the shared seam with the internal
     * constants `actor='care-service'`, `source='internal'` hard-coded SERVER-SIDE — never
     * read from client input (§4.4/§14). Case 3 (`suspended`) revokes all sessions in the
     * same transaction (must not degrade); module 5 owns that correctness.
     */
    async setStatus(targetId: number, toStatus: Status, reason: string | null): Promise<UserEntity> {
        return this.userStatus.changeStatus(targetId, toStatus, reason, "care-service", "internal");
    }
}
