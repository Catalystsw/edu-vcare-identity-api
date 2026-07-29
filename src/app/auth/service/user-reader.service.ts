import {injectable} from "tsyringe";
import type {Knex} from "knex";
import {db} from "../../../lib/knex/knex";
import * as userRepository from "../repository/user.repository";
import type {UserEntity} from "../entity/user.entity";

/**
 * Read-only seam over the `users` table, owned by `auth` (which owns `users`). Its
 * sole purpose is to break a DI cycle: `AuthService` already depends on
 * `SessionService`, so `sessions` cannot inject `AuthService` back. A narrow reader
 * lets `SessionService.rotate` read a user's CURRENT `role`/`status` (for the rotated
 * access-token claims) and lets the session list/revoke endpoints `404` on a
 * non-existent target — WITHOUT `sessions` touching another module's repository (§5).
 * Cycle: `AuthService → SessionService → UserReaderService → userRepository`.
 */
@injectable()
export class UserReaderService {
    /** Find a LIVE user by internal id, or null (soft-deleted / absent). Composes into `conn`. */
    async findActiveById(id: number, conn: Knex = db): Promise<UserEntity | null> {
        return userRepository.findById(id, conn);
    }

    /**
     * Find a LIVE user by internal id under a row lock (`SELECT … FOR UPDATE`), or null. Used
     * by `UserStatusService.changeStatus` to read + validate the CURRENT status INSIDE the
     * transaction, so two concurrent transitions serialize on the row instead of both reading
     * a stale `pending` (and both writing `from_status=pending`). MUST run inside a trx.
     */
    async findActiveByIdForUpdate(id: number, conn: Knex): Promise<UserEntity | null> {
        return userRepository.findById(id, conn, {forUpdate: true});
    }

    /**
     * Find a LIVE user by email (case-insensitive), or null. Used by
     * `EmailVerificationService.resend` to resolve the account without reaching into
     * `auth`'s repository (§5). Composes into `conn`.
     */
    async findLiveByEmail(email: string, conn: Knex = db): Promise<UserEntity | null> {
        return userRepository.findByEmail(email, conn);
    }
}
