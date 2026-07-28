import {injectable, inject} from "tsyringe";
import type {Knex} from "knex";
import {TOKENS} from "../../../lib/di/tokens";
import {withTransaction} from "../../../lib/knex/transaction";
import {logger} from "../../../lib/logger/logger";
import {generateToken, hashToken} from "../../../pkg/crypto/token";
import {addTime, isPast} from "../../../pkg/utils/time";
import {PasswordService} from "../../auth/service/password.service";
import {UserReaderService} from "../../auth/service/user-reader.service";
import {UserWriterService} from "../../auth/service/user-writer.service";
import {SessionService} from "../../sessions/service/session.service";
import type {UserEntity} from "../../auth/entity/user.entity";
import {InvalidCredentialsError} from "../../auth/errors";
import * as passwordResetRepository from "../repository/password-reset.repository";
import {sendPasswordResetEmail} from "../notification/password-reset-email.notifier";
import {TokenExpiredOrUsedError} from "../errors";

/**
 * PasswordManagementService — owns the `password_resets` table and the three password-
 * lifecycle flows (§5). `forgot` issues a single-use reset token with NO account
 * enumeration; `reset` consumes one, sets a new argon2id hash, and revokes ALL sessions;
 * `change` verifies the current password, sets the new hash, and revokes OTHER sessions.
 * The service owns transactions (opens/commits/rolls back) and passes `conn` into repos
 * and seams (§8). Hashing goes through `PasswordService`; user reads/writes through the
 * `auth` reader/writer seams; session revocation through `SessionService` — never a
 * cross-module repository (§5). The raw reset token is never logged or persisted in the clear.
 */

/** Reset-token lifetime. Module constant (§4 rule 11); promotion to env is a documented future option. */
export const PASSWORD_RESET_TTL = "1h";

@injectable()
export class PasswordManagementService {
    constructor(
        @inject(TOKENS.Db) private readonly db: Knex,
        @inject(TOKENS.PasswordService) private readonly password: PasswordService,
        @inject(TOKENS.UserReaderService) private readonly userReader: UserReaderService,
        @inject(TOKENS.UserWriterService) private readonly userWriter: UserWriterService,
        @inject(TOKENS.SessionService) private readonly sessions: SessionService,
    ) {}

    /**
     * Issue a single-use reset token IF the account exists — no enumeration (rule 7): an
     * unknown email no-ops and returns identically. For a live account, in ONE trx delete
     * the user's outstanding tokens (invalidate prior, rule 8) then insert a fresh one; the
     * raw token is handed to the fire-and-forget notification path (never awaited into the
     * response, never logged; rule 12).
     */
    async forgot(email: string): Promise<void> {
        const user = await this.userReader.findLiveByEmail(email.toLowerCase());
        if (!user) {
            return;
        }

        const rawToken = await withTransaction(this.db, async (trx) => {
            await passwordResetRepository.deleteOutstandingForUser(user.id, trx);
            const raw = generateToken();
            await passwordResetRepository.insert(
                {user_id: user.id, token: hashToken(raw), expires_at: addTime(new Date(), PASSWORD_RESET_TTL)},
                trx,
            );
            return raw;
        });

        this.dispatchResetEmail(user, rawToken);
    }

    /**
     * Consume a reset token and set a new password — atomically (rules 1–4, 10). The
     * token is read `FOR UPDATE` (rule 13); unknown / already-used / expired / owner-absent
     * all collapse to a single `410 TokenExpiredOrUsed`. On success, in the SAME trx:
     * mark the token used, write the new argon2id hash, and revoke ALL of the user's
     * sessions (rule 3). Any throw rolls the whole trx back (rule 4).
     */
    async reset(rawToken: string, newPassword: string): Promise<void> {
        await withTransaction(this.db, async (trx) => {
            const row = await passwordResetRepository.findByTokenHash(hashToken(rawToken), trx);
            if (!row || row.usedAt !== null || isPast(row.expiresAt)) {
                throw TokenExpiredOrUsedError;
            }

            // Target user is resolved from the token row, never from client input (rule 10).
            const user = await this.userReader.findActiveById(row.userId, trx);
            if (!user) {
                throw TokenExpiredOrUsedError;
            }

            const newHash = await this.password.hash(newPassword);
            await passwordResetRepository.markUsed(row.id, trx);
            await this.userWriter.setPasswordHash(user.id, newHash, trx);
            await this.sessions.revokeAllForUser(user.id, trx);
        });
    }

    /**
     * Change the authenticated caller's password (rules 5, 6, 9). Verify the CURRENT
     * password first — a mismatch (or defensively-absent user) is `401 InvalidCredentials`
     * with NO write. On success, in ONE trx: write the new argon2id hash and revoke every
     * OTHER session, keeping the one the caller is acting from (`callerRawRefresh`).
     */
    async change(
        userId: number,
        currentPassword: string,
        newPassword: string,
        callerRawRefresh: string,
    ): Promise<void> {
        const user = await this.userReader.findActiveById(userId);
        if (!user) {
            throw InvalidCredentialsError;
        }

        const ok = await this.password.verify(user.passwordHash, currentPassword);
        if (!ok) {
            throw InvalidCredentialsError;
        }

        const newHash = await this.password.hash(newPassword);
        await withTransaction(this.db, async (trx) => {
            await this.userWriter.setPasswordHash(user.id, newHash, trx);
            await this.sessions.revokeAllExcept(user.id, callerRawRefresh, trx);
        });
    }

    /**
     * Hand the raw token to the notification seam fire-and-forget: never awaited into the
     * request path, and a failure is logged WITHOUT the token and never propagated (§18,
     * rule 12).
     */
    private dispatchResetEmail(user: UserEntity, rawToken: string): void {
        void sendPasswordResetEmail(user, rawToken).catch((err) =>
            logger.warn("Password-reset email dispatch failed", {
                userId: user.id,
                error: (err as Error).message,
            }),
        );
    }
}
