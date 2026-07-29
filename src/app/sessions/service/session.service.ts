import {injectable, inject} from "tsyringe";
import type {Knex} from "knex";
import {v4 as uuidv4} from "uuid";
import {TOKENS} from "../../../lib/di/tokens";
import {db} from "../../../lib/knex/knex";
import {withTransaction} from "../../../lib/knex/transaction";
import {env} from "../../../lib/config/env";
import {signAccessToken} from "../../../lib/auth/access-token";
import {InvalidTokenError, ForbiddenError} from "../../../lib/auth/errors";
import {generateToken, hashToken} from "../../../pkg/crypto/token";
import {addTime, isPast} from "../../../pkg/utils/time";
import type {AuthUser} from "../../../lib/types/express";
import {UserReaderService} from "../../auth/service/user-reader.service";
import type {IssuedSession} from "../../auth/types";
import {SessionEntity} from "../entity/session.entity";
import type {RotateResult} from "../types";
import {NotFoundError} from "../errors";
import * as refreshTokenRepository from "../repository/refresh-token.repository";

/**
 * SessionService — owns the refresh-token / session lifecycle (§4). `issue` mints the
 * first token of a fresh family at login; `rotate` implements ADR 0002 rotation with
 * reuse detection → family revocation; the list/revoke surfaces enforce owner-or-admin
 * server-side. Owns transactions (opens/commits/rolls back), passes `conn` into repos,
 * throws AppError, and never logs raw tokens. Reads on `users` go through the read-only
 * `UserReaderService` seam (never another module's repository, §5) to avoid a DI cycle
 * with `AuthService`.
 */
@injectable()
export class SessionService {
    constructor(
        @inject(TOKENS.UserReaderService) private readonly userReader: UserReaderService,
    ) {}

    /**
     * Mint the first rotating refresh token of a NEW family (one login = one family,
     * ADR 0002). Stores only the SHA-256 hash + an app-generated UUID v4 `family_id`,
     * and returns the RAW token for the cookie (never logged/persisted). Signature
     * unchanged so `AuthService.login` keeps calling it identically (§4.5).
     */
    async issue(userId: number, deviceInfo: string | null, conn: Knex = db): Promise<IssuedSession> {
        const rawToken = generateToken();
        const expiresAt = addTime(new Date(), `${env.jwt.refreshTtlDays}d`);
        await refreshTokenRepository.insert(
            {
                user_id: userId,
                token_hash: hashToken(rawToken),
                family_id: uuidv4(),
                expires_at: expiresAt,
                device_info: deviceInfo,
            },
            conn,
        );
        return {rawToken, expiresAt};
    }

    /** Revoke the current session (idempotent — a missing/dead token still succeeds). */
    async revokeCurrent(rawRefreshToken: string, conn: Knex = db): Promise<void> {
        if (!rawRefreshToken) return;
        await refreshTokenRepository.revokeByTokenHash(hashToken(rawRefreshToken), conn);
    }

    /**
     * Rotate the presented refresh token (§4.1). The ENTIRE read→check→rotate sequence
     * runs in ONE transaction: the presented row is read `FOR UPDATE` (step 2) so two
     * concurrent refreshes of the SAME still-live token genuinely serialize on it — the
     * loser re-reads it already-revoked and takes the reuse path rather than both minting
     * a child. On success: revoke the presented row and insert a child in the SAME family,
     * then mint a fresh access JWT carrying the user's CURRENT role/status. Reuse of an
     * already-revoked token — OR a `revokeById` that matches 0 rows (the presented row was
     * revoked out from under us between the read and the revoke, i.e. a lost rotation race,
     * defense-in-depth behind the lock) — revokes the whole family → 401 and inserts NO
     * child (single-use guaranteed). Every failure mode returns the identical
     * `InvalidTokenError` (no enumeration).
     */
    async rotate(rawRefreshToken: string, deviceInfo: string | null, conn: Knex = db): Promise<RotateResult> {
        // 1. Presence — blank/missing is not enumerable from unknown/expired.
        if (!rawRefreshToken) {
            throw InvalidTokenError;
        }

        const tokenHash = hashToken(rawRefreshToken);
        const newRaw = generateToken();
        const newExpires = addTime(new Date(), `${env.jwt.refreshTtlDays}d`);

        const trx = await conn.transaction();
        let committed = false;
        try {
            // 2. Locked hash lookup (idx_refresh_tokens_token_hash + row lock). The lock
            //    serializes concurrent refreshes of the same token on this row.
            const row = await refreshTokenRepository.findByHash(tokenHash, trx, {forUpdate: true});
            if (!row) {
                throw InvalidTokenError;
            }

            // 2b. Serialize with the bulk-revoke path on this user: take the per-user advisory
            //    lock (held to commit) BEFORE minting a child, so a concurrent suspension /
            //    password-reset bulk revoke cannot run between our reuse check and the child
            //    insert and leave the freshly-minted token alive (§13 rule 5 / ADR 0002).
            await refreshTokenRepository.acquireUserLock(row.userId, trx);

            // 3. Reuse detection — an already-revoked token means theft/replay (or a
            //    serialized concurrent rotate): revoke the entire family, then commit so
            //    it persists, then throw.
            if (row.revokedAt !== null) {
                await refreshTokenRepository.revokeFamily(row.familyId, trx);
                await trx.commit();
                committed = true;
                throw InvalidTokenError;
            }

            // 4. Expiry — expired-but-not-revoked is not reuse; 401 with the family intact.
            if (isPast(row.expiresAt)) {
                throw InvalidTokenError;
            }

            // 5. Load the user for the fresh claims; a removed/soft-deleted account → 401.
            const user = await this.userReader.findActiveById(row.userId, trx);
            if (!user) {
                throw InvalidTokenError;
            }

            // 6. Revoke the presented row. `revokeById` guards `WHERE revoked_at IS NULL`,
            //    so a 0-row result means it was concurrently revoked between our locked
            //    read and here → treat as reuse: revoke the family, commit, 401, NO child.
            const revoked = await refreshTokenRepository.revokeById(row.id, trx);
            if (revoked === 0) {
                await refreshTokenRepository.revokeFamily(row.familyId, trx);
                await trx.commit();
                committed = true;
                throw InvalidTokenError;
            }

            // 7. Insert the child in the SAME family and commit — single-use rotation.
            await refreshTokenRepository.insert(
                {
                    user_id: row.userId,
                    token_hash: hashToken(newRaw),
                    family_id: row.familyId,
                    expires_at: newExpires,
                    device_info: deviceInfo,
                },
                trx,
            );
            await trx.commit();
            committed = true;

            // 8. Mint the fresh access token with the SAME claim set as login (current role/status)
            //    and hand the raw token + expiry back to the controller for the cookies.
            const accessToken = signAccessToken({userId: user.id, role: user.role, status: user.status});
            return {accessToken, refresh: {rawToken: newRaw, expiresAt: newExpires}, user};
        } catch (err) {
            if (!committed) {
                await trx.rollback();
            }
            throw err;
        }
    }

    /**
     * List a user's ACTIVE sessions and resolve the `current` flag (§4.2). A session is
     * current iff its `token_hash` matches the hash of the caller's presented refresh
     * cookie; an admin viewing another user matches none → all `false`. No authz here.
     */
    async listActiveForUser(
        userId: number,
        currentRawToken?: string,
        conn: Knex = db,
    ): Promise<SessionEntity[]> {
        const sessions = await refreshTokenRepository.listActiveForUser(userId, conn);
        const currentHash = currentRawToken ? hashToken(currentRawToken) : null;
        for (const session of sessions) {
            session.isCurrent = currentHash !== null && session.tokenHash === currentHash;
        }
        return sessions;
    }

    /**
     * Revoke ALL of a user's live sessions ("log out everywhere" / suspension /
     * password change). UN-authorized primitive — consumed by modules 4/5/6 inside
     * their own transactions, and by the DELETE endpoint AFTER its authz check. Returns
     * the count revoked; idempotent (a second call revokes 0).
     */
    async revokeAllForUser(userId: number, conn: Knex = db): Promise<number> {
        // Serialize with `rotate` via the per-user advisory lock, INSIDE a transaction so the
        // lock is held until commit: a concurrent rotation blocks here and its child is then
        // included in the revoke — no live token survives suspension/password-reset (rule 5).
        return withTransaction(conn, async (trx) => {
            await refreshTokenRepository.acquireUserLock(userId, trx);
            return refreshTokenRepository.revokeAllForUser(userId, trx);
        });
    }

    /**
     * Revoke ALL of a user's live sessions EXCEPT the one presented in `keepRawToken`
     * (password change: kick every OTHER device while the caller keeps the session they
     * are acting from, decision 4 / ADR 0002). Hashes the raw token here so the repository
     * only ever sees the at-rest form. A blank `keepRawToken` hashes to a value no row
     * carries → every session is revoked (fail-safe). Returns the count revoked.
     */
    async revokeAllExcept(userId: number, keepRawToken: string, conn: Knex = db): Promise<number> {
        const keepHash = keepRawToken ? hashToken(keepRawToken) : "";
        // Same per-user advisory lock as `revokeAllForUser`/`rotate` (held to commit) so a
        // concurrent rotation cannot slip a new live token past this bulk revoke (rule 5).
        return withTransaction(conn, async (trx) => {
            await refreshTokenRepository.acquireUserLock(userId, trx);
            return refreshTokenRepository.revokeAllExcept(userId, keepHash, trx);
        });
    }

    /** Endpoint helper: authorize owner-or-admin, then list the target's active sessions. */
    async listSessions(
        caller: AuthUser,
        targetId: number,
        currentRawToken?: string,
        conn: Knex = db,
    ): Promise<SessionEntity[]> {
        await this.assertOwnerOrAdmin(caller, targetId, conn);
        return this.listActiveForUser(targetId, currentRawToken, conn);
    }

    /** Endpoint helper: authorize owner-or-admin, then revoke all the target's sessions. */
    async revokeSessions(caller: AuthUser, targetId: number, conn: Knex = db): Promise<number> {
        await this.assertOwnerOrAdmin(caller, targetId, conn);
        return this.revokeAllForUser(targetId, conn);
    }

    /**
     * Ownership/role guard resolved SERVER-SIDE from the verified JWT (§14), never from
     * client input. Owner (`caller.userId === targetId`) passes without an existence
     * read — a valid JWT implies the caller exists. A non-owner admin passes only if the
     * target is a live user (else 404). Anyone else → 403.
     */
    private async assertOwnerOrAdmin(caller: AuthUser, targetId: number, conn: Knex): Promise<void> {
        if (Number(caller.userId) === targetId) {
            return;
        }
        if (caller.role !== "admin") {
            throw ForbiddenError;
        }
        const target = await this.userReader.findActiveById(targetId, conn);
        if (!target) {
            throw NotFoundError;
        }
    }
}
