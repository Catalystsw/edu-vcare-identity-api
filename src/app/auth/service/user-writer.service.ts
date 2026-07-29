import {injectable} from "tsyringe";
import type {Knex} from "knex";
import {db} from "../../../lib/knex/knex";
import * as userRepository from "../repository/user.repository";

/**
 * Narrow write seam over the `users` table, owned by `auth` (which owns `users`).
 * Mirrors `UserReaderService` so cross-module writers never touch another module's
 * repository (§5). Its sole use today: `EmailVerificationService.verify` sets
 * `email_verified_at` after consuming a token. Keeps the graph acyclic —
 * `EmailVerificationService → UserWriterService → userRepository` with no back-edge.
 */
@injectable()
export class UserWriterService {
    /**
     * Set the user's `email_verified_at` (idempotent — a no-op if already verified).
     * NEVER changes `status` (§13 rule 4). Composes into the caller's `conn`.
     */
    async markEmailVerified(userId: number, conn: Knex = db): Promise<void> {
        await userRepository.markEmailVerified(userId, conn);
    }

    /**
     * Set the user's argon2 `password_hash` (password reset/change). The plaintext is
     * hashed by `PasswordService` before it ever reaches this seam (§13.1). Composes into
     * the caller's `conn` so the hash write is part of the same trx as the session
     * revocation (all-or-nothing, §8). Graph: `PasswordManagementService → UserWriterService → userRepository`.
     */
    async setPasswordHash(userId: number, hash: string, conn: Knex = db): Promise<void> {
        await userRepository.setPasswordHash(userId, hash, conn);
    }
}
