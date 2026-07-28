import {injectable, inject} from "tsyringe";
import type {Knex} from "knex";
import {TOKENS} from "../../../lib/di/tokens";
import {db} from "../../../lib/knex/knex";
import {withTransaction} from "../../../lib/knex/transaction";
import {logger} from "../../../lib/logger/logger";
import {generateToken, hashToken} from "../../../pkg/crypto/token";
import {addTime, isPast} from "../../../pkg/utils/time";
import {UserReaderService} from "../../auth/service/user-reader.service";
import {UserWriterService} from "../../auth/service/user-writer.service";
import type {UserEntity} from "../../auth/entity/user.entity";
import type {IssuedToken} from "../../auth/types";
import * as emailVerificationRepository from "../repository/email-verification.repository";
import {sendVerificationEmail} from "../notification/verification-email.notifier";
import {TokenExpiredOrUsedError} from "../errors";

/**
 * EmailVerificationService — owns the `email_verifications` table (§5). `issue` mints a
 * single-use token (register seam); `verify` consumes one and stamps `users.email_verified_at`;
 * `resend` invalidates a user's prior token and mints a fresh one. Only the SHA-256 hash is
 * stored — the raw token is never logged or persisted. The service owns transactions
 * (opens/commits/rolls back) and passes `conn` into repos/seams (§8). Reads/writes to `users`
 * go through the `auth`-owned reader/writer seams, never a cross-module repository.
 * Graph: `AuthService → EmailVerificationService → { UserReaderService, UserWriterService } → userRepository`.
 */

/** Verification-token lifetime. Module constant (§4 rule 10); promotion to env is a documented future option. */
export const EMAIL_VERIFICATION_TTL = "24h";

@injectable()
export class EmailVerificationService {
    constructor(
        @inject(TOKENS.Db) private readonly db: Knex,
        @inject(TOKENS.UserReaderService) private readonly userReader: UserReaderService,
        @inject(TOKENS.UserWriterService) private readonly userWriter: UserWriterService,
    ) {}

    /**
     * Mint a single-use token, store only its SHA-256 hash, and return the RAW token for
     * the notification path. Runs inside the caller's transaction via `conn` (register
     * calls it in the same trx as the user insert — all-or-nothing, §8).
     */
    async issue(userId: number, conn: Knex = db): Promise<IssuedToken> {
        const rawToken = generateToken();
        const expiresAt = addTime(new Date(), EMAIL_VERIFICATION_TTL);
        await emailVerificationRepository.insert(
            {user_id: userId, token: hashToken(rawToken), expires_at: expiresAt},
            conn,
        );
        return {rawToken, expiresAt};
    }

    /**
     * Consume a verification token and mark the user's email verified — atomically (§4
     * rules 1–6). Unknown / already-consumed / expired / owner-absent all collapse to a
     * single `410 TokenExpiredOrUsed`. NEVER touches `status`. An already-verified user
     * still consumes the token (idempotent hygiene) and returns `200` unchanged (rule 5).
     * When a `conn` is supplied the caller owns the trx; otherwise the service owns one.
     */
    async verify(rawToken: string, conn?: Knex): Promise<UserEntity> {
        return conn
            ? this.verifyWithin(rawToken, conn)
            : withTransaction(this.db, (trx) => this.verifyWithin(rawToken, trx));
    }

    private async verifyWithin(rawToken: string, conn: Knex): Promise<UserEntity> {
        const row = await emailVerificationRepository.findByTokenHash(hashToken(rawToken), conn);
        if (!row || row.verifiedAt !== null || isPast(row.expiresAt)) {
            throw TokenExpiredOrUsedError;
        }

        const user = await this.userReader.findActiveById(row.userId, conn);
        if (!user) {
            // Defensive: owner soft-deleted/absent. Reveal only that the token is unusable.
            throw TokenExpiredOrUsedError;
        }

        await emailVerificationRepository.markVerified(row.id, conn);

        // Already verified → benign no-op: token is consumed, user is not re-written (rule 5).
        if (user.emailVerifiedAt) {
            return user;
        }

        await this.userWriter.markEmailVerified(user.id, conn);
        const refreshed = await this.userReader.findActiveById(user.id, conn);
        return refreshed ?? user;
    }

    /**
     * Re-issue a verification token for `email` with NO account enumeration (§4 rules
     * 7–9): a non-existent email and an already-verified account both no-op and return
     * (the controller always replies `200`). Otherwise, in one trx, delete the user's
     * outstanding tokens then mint a fresh one; the raw token is handed to the
     * fire-and-forget notification path (never awaited into the response, never logged).
     */
    async resend(email: string, conn?: Knex): Promise<void> {
        const user = await this.userReader.findLiveByEmail(email, conn ?? db);
        if (!user || user.emailVerifiedAt) {
            return;
        }

        const issued = conn
            ? await this.reissueWithin(user.id, conn)
            : await withTransaction(this.db, (trx) => this.reissueWithin(user.id, trx));

        this.dispatchVerificationEmail(user, issued.rawToken);
    }

    private async reissueWithin(userId: number, conn: Knex): Promise<IssuedToken> {
        await emailVerificationRepository.deleteOutstandingForUser(userId, conn);
        return this.issue(userId, conn);
    }

    /**
     * Hand the raw token to the notification seam fire-and-forget: never awaited into the
     * request path, and a failure is logged WITHOUT the token and never propagated (§18,
     * rule 12).
     */
    private dispatchVerificationEmail(user: UserEntity, rawToken: string): void {
        void sendVerificationEmail(user, rawToken).catch((err) =>
            logger.warn("Verification email dispatch failed", {
                userId: user.id,
                error: (err as Error).message,
            }),
        );
    }
}
