import {injectable, inject} from "tsyringe";
import type {Knex} from "knex";
import {TOKENS} from "../../../lib/di/tokens";
import {signAccessToken} from "../../../lib/auth/access-token";
import {withTransaction} from "../../../lib/knex/transaction";
import {isUniqueViolation} from "../../../lib/knex/errors";
import {logger} from "../../../lib/logger/logger";
import {EmailVerificationService} from "../../email-verification/service/email-verification.service";
import {SessionService} from "../../sessions/service/session.service";
import {PasswordService} from "./password.service";
import {sendVerificationEmail} from "../notification/verification-email.notifier";
import * as userRepository from "../repository/user.repository";
import type {UserEntity} from "../entity/user.entity";
import {Status} from "../enums";
import {InvalidCredentialsError, EmailInUseError, UserNotFoundError} from "../errors";
import type {LoginResult, UpdateUserPatch, UpdateUserRow} from "../types";
import type {RegisterRequestDto} from "../dto/register-request.dto";
import type {LoginRequestDto} from "../dto/login-request.dto";

/**
 * AuthService — business logic for registration, login, logout, and self-profile
 * (§4). Owns transactions (opens/commits/rolls back), passes `conn` into repos and
 * seams, and throws AppError. Never logs passwords, hashes, tokens, or secrets.
 */
@injectable()
export class AuthService {
    constructor(
        @inject(TOKENS.Db) private readonly db: Knex,
        @inject(TOKENS.EmailVerificationService) private readonly emailVerification: EmailVerificationService,
        @inject(TOKENS.SessionService) private readonly sessions: SessionService,
        @inject(TOKENS.PasswordService) private readonly password: PasswordService,
    ) {}

    /**
     * Register a new PENDING account and issue its first email-verification token in
     * ONE transaction (§4 rule 2). Duplicate live email → 409 (pre-check + unique-
     * violation catch). Always writes status=pending / email_verified_at=NULL (rule 3).
     */
    async register(dto: RegisterRequestDto): Promise<UserEntity> {
        // Normalize email to lower-case so storage and every later lookup agree
        // (register `Sam@x.com` must be found by login `sam@x.com`, and the two must
        // count as the same account under uq_users_email). DTO stays read-only.
        const email = dto.email.toLowerCase();

        const existing = await userRepository.findByEmail(email);
        if (existing) {
            throw EmailInUseError;
        }

        const passwordHash = await this.password.hash(dto.password);

        try {
            const {user, rawToken} = await withTransaction(this.db, async (trx) => {
                const created = await userRepository.insert(
                    {
                        email,
                        phone: dto.phone ?? null,
                        password_hash: passwordHash,
                        full_name: dto.fullName,
                        role: dto.role,
                        status: Status.Pending,
                        timezone: dto.timezone,
                        locale: dto.locale,
                    },
                    trx,
                );
                // Capture the RAW verification token so it can be delivered after commit — a
                // discarded token here would leave the account unverifiable (email dead-end).
                const issued = await this.emailVerification.issue(created.id, trx);
                return {user: created, rawToken: issued.rawToken};
            });

            // Only AFTER the trx commits (the account + token durably exist) hand the raw token
            // to the fire-and-forget notifier: never awaited into the response, never logged,
            // and a send failure can never fail the registration (§18, rule 12).
            this.dispatchVerificationEmail(user, rawToken);
            return user;
        } catch (err) {
            // withTransaction has already rolled back; map the unique-violation to 409.
            if (isUniqueViolation(err)) {
                throw EmailInUseError;
            }
            throw err;
        }
    }

    /**
     * Fire-and-forget verification-email hand-off (§18, rule 12): never awaited into the
     * request path, and a failure is logged WITHOUT the token and never propagated.
     */
    private dispatchVerificationEmail(user: UserEntity, rawToken: string): void {
        void sendVerificationEmail(user, rawToken).catch((err) =>
            logger.warn("Verification email dispatch failed", {
                userId: user.id,
                error: (err as Error).message,
            }),
        );
    }

    /**
     * Verify credentials, mint the access token, and issue the first refresh session
     * (§4 rules 5–7, 12). Timing-safe and non-enumerating: unknown email still runs a
     * dummy argon2 verify; unknown-email, wrong-password, and suspended/rejected all
     * return the identical generic 401 with NO session written.
     */
    async login(dto: LoginRequestDto, deviceInfo: string | null): Promise<LoginResult> {
        // Same normalization as register so a case-variant email still resolves.
        const user = await userRepository.findByEmail(dto.email.toLowerCase());

        if (!user) {
            // Equalise timing so a missing account is indistinguishable from a wrong password.
            await this.password.verify(await this.dummyHash(), dto.password);
            throw InvalidCredentialsError;
        }

        const ok = await this.password.verify(user.passwordHash, dto.password);
        if (!ok) {
            throw InvalidCredentialsError;
        }

        // Status gate (decision #2): block suspended/rejected with the same generic 401,
        // and write NO session. pending/active proceed (JWT carries status for Care).
        if (user.status === Status.Suspended || user.status === Status.Rejected) {
            throw InvalidCredentialsError;
        }

        const accessToken = signAccessToken({userId: user.id, role: user.role, status: user.status});
        const refresh = await this.sessions.issue(user.id, deviceInfo);
        return {user, accessToken, refresh};
    }

    /** Revoke the current session (idempotent — a missing/dead token still succeeds). */
    async logout(rawRefreshToken: string): Promise<void> {
        await this.sessions.revokeCurrent(rawRefreshToken);
    }

    /** Load the caller's own profile by internal id (§4 rule 9). */
    async getMe(userId: number): Promise<UserEntity> {
        const user = await userRepository.findById(userId);
        if (!user) {
            throw UserNotFoundError;
        }
        return user;
    }

    /**
     * Partial self-update (§4 rules 10–11). Only profile fields are mapped; role/
     * status/email/verification are never in the column set. `updated_at` is bumped
     * by the repository.
     */
    async updateMe(userId: number, patch: UpdateUserPatch): Promise<UserEntity> {
        const row: UpdateUserRow = {};
        if (patch.fullName !== undefined) row.full_name = patch.fullName;
        if (patch.phone !== undefined) row.phone = patch.phone;
        if (patch.avatarUrl !== undefined) row.avatar_url = patch.avatarUrl;
        if (patch.timezone !== undefined) row.timezone = patch.timezone;
        if (patch.locale !== undefined) row.locale = patch.locale;

        const user = await userRepository.updateById(userId, row);
        if (!user) {
            throw UserNotFoundError;
        }
        return user;
    }

    /** Lazily-built, cached dummy argon2id hash for constant-time unknown-email login. */
    private dummyHashCache: Promise<string> | null = null;
    private dummyHash(): Promise<string> {
        if (!this.dummyHashCache) {
            this.dummyHashCache = this.password.hash("timing-equalisation-placeholder");
        }
        return this.dummyHashCache;
    }
}
