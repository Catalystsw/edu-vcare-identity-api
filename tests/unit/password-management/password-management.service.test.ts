import type {Knex} from "knex";
import {
    PasswordManagementService,
    PASSWORD_RESET_TTL,
} from "../../../src/app/password-management/service/password-management.service";
import * as passwordResetRepository from "../../../src/app/password-management/repository/password-reset.repository";
import {sendPasswordResetEmail} from "../../../src/app/password-management/notification/password-reset-email.notifier";
import {PasswordResetEntity} from "../../../src/app/password-management/entity/password-reset.entity";
import {TokenExpiredOrUsedError} from "../../../src/app/password-management/errors";
import {InvalidCredentialsError} from "../../../src/app/auth/errors";
import {UserEntity} from "../../../src/app/auth/entity/user.entity";
import {Role, Status} from "../../../src/app/auth/enums";
import type {PasswordService} from "../../../src/app/auth/service/password.service";
import type {UserReaderService} from "../../../src/app/auth/service/user-reader.service";
import type {UserWriterService} from "../../../src/app/auth/service/user-writer.service";
import type {SessionService} from "../../../src/app/sessions/service/session.service";
import {hashToken} from "../../../src/pkg/crypto/token";
import {addTime, toMs} from "../../../src/pkg/utils/time";
import {logger} from "../../../src/lib/logger/logger";

/**
 * Unit: PasswordManagementService in isolation (§12) — the repository, the shared
 * PasswordService (argon2), both `auth` seams, the SessionService, the DB transaction,
 * and the fire-and-forget notifier are all mocked (the ONLY place mocks are allowed).
 * Covers every §4 business rule (1–13). Postgres/Redis are never touched here; the real
 * DB/HTTP wiring is exercised by the integration suite.
 */

// The repository + the notifier are collaborators — mockable ONLY in a unit test (§12).
jest.mock("../../../src/app/password-management/repository/password-reset.repository");
jest.mock("../../../src/app/password-management/notification/password-reset-email.notifier");
// generateToken is random; pin it so we can assert the stored hash / notifier payload
// deterministically. hashToken stays REAL so "stored == SHA-256(raw)" is a real check.
jest.mock("../../../src/pkg/crypto/token", () => {
    const actual = jest.requireActual("../../../src/pkg/crypto/token");
    return {...actual, generateToken: jest.fn(() => "fixed-raw-token")};
});

const mockedRepo = passwordResetRepository as jest.Mocked<typeof passwordResetRepository>;
const mockedNotifier = sendPasswordResetEmail as jest.MockedFunction<typeof sendPasswordResetEmail>;

const RAW = "fixed-raw-token";
const NEW_HASH = "$argon2id$v=19$new-hash";

/** Outstanding, non-expired reset row by default. */
function reset(overrides: Partial<PasswordResetEntity> = {}): PasswordResetEntity {
    return new PasswordResetEntity({
        id: 10,
        userId: 42,
        token: hashToken(RAW),
        expiresAt: addTime(new Date(), "1h"),
        usedAt: null,
        createdAt: new Date("2026-07-28T00:00:00Z"),
        ...overrides,
    });
}

function userEntity(overrides: Partial<UserEntity> = {}): UserEntity {
    return new UserEntity({
        id: 42,
        publicId: "11111111-1111-1111-1111-111111111111",
        email: "user@example.com",
        phone: null,
        passwordHash: "$argon2id$v=19$old-hash",
        fullName: "Test User",
        avatarUrl: null,
        role: Role.Patient,
        status: Status.Active,
        emailVerifiedAt: null,
        timezone: "UTC",
        locale: "en",
        createdAt: new Date("2026-07-28T00:00:00Z"),
        updatedAt: new Date("2026-07-28T00:00:00Z"),
        deletedAt: null,
        ...overrides,
    });
}

/** Let the fire-and-forget notifier `.catch(...)` microtask settle before asserting. */
async function flushMicrotasks(): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
}

describe("PasswordManagementService", () => {
    let service: PasswordManagementService;
    let trx: {commit: jest.Mock; rollback: jest.Mock};
    let mockDb: Knex;
    let password: jest.Mocked<Pick<PasswordService, "hash" | "verify">>;
    let userReader: jest.Mocked<Pick<UserReaderService, "findActiveById" | "findLiveByEmail">>;
    let userWriter: jest.Mocked<Pick<UserWriterService, "setPasswordHash">>;
    let sessions: jest.Mocked<Pick<SessionService, "revokeAllForUser" | "revokeAllExcept">>;

    beforeEach(() => {
        trx = {
            commit: jest.fn().mockResolvedValue(undefined),
            rollback: jest.fn().mockResolvedValue(undefined),
        };
        mockDb = {transaction: jest.fn().mockResolvedValue(trx)} as unknown as Knex;
        password = {
            hash: jest.fn().mockResolvedValue(NEW_HASH),
            verify: jest.fn().mockResolvedValue(true),
        };
        userReader = {findActiveById: jest.fn(), findLiveByEmail: jest.fn()};
        userWriter = {setPasswordHash: jest.fn().mockResolvedValue(undefined)};
        sessions = {
            revokeAllForUser: jest.fn().mockResolvedValue(3),
            revokeAllExcept: jest.fn().mockResolvedValue(2),
        };
        service = new PasswordManagementService(
            mockDb,
            password as unknown as PasswordService,
            userReader as unknown as UserReaderService,
            userWriter as unknown as UserWriterService,
            sessions as unknown as SessionService,
        );

        mockedRepo.insert.mockResolvedValue(undefined);
        mockedRepo.findByTokenHash.mockResolvedValue(null);
        mockedRepo.markUsed.mockResolvedValue(1);
        mockedRepo.deleteOutstandingForUser.mockResolvedValue(1);
        mockedNotifier.mockResolvedValue(undefined);
    });

    describe("forgot", () => {
        it("should no-op (no trx, no delete, no insert, no notify) for an unknown email — no enumeration (rule 7)", async () => {
            userReader.findLiveByEmail.mockResolvedValue(null);

            await expect(service.forgot("ghost@example.com")).resolves.toBeUndefined();

            expect(mockDb.transaction).not.toHaveBeenCalled();
            expect(mockedRepo.deleteOutstandingForUser).not.toHaveBeenCalled();
            expect(mockedRepo.insert).not.toHaveBeenCalled();
            expect(mockedNotifier).not.toHaveBeenCalled();
        });

        it("should return an identical (void/200) result for unknown and existing accounts (no enumeration, rule 7)", async () => {
            userReader.findLiveByEmail.mockResolvedValueOnce(null);
            const unknown = await service.forgot("ghost@example.com");
            userReader.findLiveByEmail.mockResolvedValueOnce(userEntity());
            const existing = await service.forgot("user@example.com");

            expect(unknown).toBeUndefined();
            expect(existing).toBeUndefined();
        });

        it("should delete the prior outstanding token then insert a fresh one in ONE trx and notify (rule 8)", async () => {
            userReader.findLiveByEmail.mockResolvedValue(userEntity());

            await service.forgot("user@example.com");
            await flushMicrotasks();

            expect(mockedRepo.deleteOutstandingForUser).toHaveBeenCalledWith(42, trx);
            expect(mockedRepo.insert).toHaveBeenCalledWith(expect.any(Object), trx);
            expect(trx.commit).toHaveBeenCalledTimes(1);
            expect(mockedNotifier).toHaveBeenCalledWith(expect.objectContaining({id: 42}), RAW);
        });

        it("should look the account up by the lower-cased email (rule 7)", async () => {
            userReader.findLiveByEmail.mockResolvedValue(userEntity());

            await service.forgot("User@Example.COM");

            expect(userReader.findLiveByEmail).toHaveBeenCalledWith("user@example.com");
        });

        it("should store ONLY the SHA-256 hash of the new token, never the raw token (rule 9 / §7)", async () => {
            userReader.findLiveByEmail.mockResolvedValue(userEntity());

            await service.forgot("user@example.com");

            const inserted = mockedRepo.insert.mock.calls[0][0];
            expect(inserted.token).toBe(hashToken(RAW));
            expect(inserted.token).not.toBe(RAW);
            expect(inserted.user_id).toBe(42);
        });

        it(`should stamp expires_at ~${PASSWORD_RESET_TTL} out (rule 11)`, async () => {
            userReader.findLiveByEmail.mockResolvedValue(userEntity());
            const before = Date.now();

            await service.forgot("user@example.com");

            const after = Date.now();
            const inserted = mockedRepo.insert.mock.calls[0][0];
            const expiresMs = inserted.expires_at.getTime();
            expect(expiresMs).toBeGreaterThanOrEqual(before + toMs(PASSWORD_RESET_TTL) - 1000);
            expect(expiresMs).toBeLessThanOrEqual(after + toMs(PASSWORD_RESET_TTL) + 1000);
        });

        it("should still commit and return 200 when the notifier throws, logging WITHOUT the raw token (rule 12)", async () => {
            userReader.findLiveByEmail.mockResolvedValue(userEntity());
            mockedNotifier.mockRejectedValue(new Error("smtp down"));
            const warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => undefined);

            await expect(service.forgot("user@example.com")).resolves.toBeUndefined();
            await flushMicrotasks();

            expect(trx.commit).toHaveBeenCalledTimes(1);
            expect(warnSpy).toHaveBeenCalledTimes(1);
            const logged = JSON.stringify(warnSpy.mock.calls[0]);
            expect(logged).not.toContain(RAW);
            warnSpy.mockRestore();
        });

        it("should hand the raw token to the notifier fire-and-forget, never awaiting it into the response (rule 12)", async () => {
            userReader.findLiveByEmail.mockResolvedValue(userEntity());
            let released!: () => void;
            mockedNotifier.mockReturnValue(new Promise<void>((resolve) => {
                released = resolve;
            }));

            // Resolves even though the notifier promise is still pending.
            await expect(service.forgot("user@example.com")).resolves.toBeUndefined();
            expect(mockedNotifier).toHaveBeenCalledTimes(1);
            released();
        });
    });

    describe("reset", () => {
        it("should consume the token, set the new argon2 hash, and revoke ALL sessions in ONE trx (rule 3)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(reset());
            userReader.findActiveById.mockResolvedValue(userEntity());

            await service.reset(RAW, "brand-new-pw");

            expect(mockedRepo.findByTokenHash).toHaveBeenCalledWith(hashToken(RAW), trx);
            expect(password.hash).toHaveBeenCalledWith("brand-new-pw");
            expect(mockedRepo.markUsed).toHaveBeenCalledWith(10, trx);
            expect(userWriter.setPasswordHash).toHaveBeenCalledWith(42, NEW_HASH, trx);
            expect(sessions.revokeAllForUser).toHaveBeenCalledWith(42, trx);
            expect(sessions.revokeAllExcept).not.toHaveBeenCalled();
            expect(trx.commit).toHaveBeenCalledTimes(1);
            expect(trx.rollback).not.toHaveBeenCalled();
        });

        it("should return 410 and roll back with no writes when the token is unknown (rule 1)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(null);

            await expect(service.reset(RAW, "brand-new-pw")).rejects.toBe(TokenExpiredOrUsedError);
            expect(password.hash).not.toHaveBeenCalled();
            expect(mockedRepo.markUsed).not.toHaveBeenCalled();
            expect(userWriter.setPasswordHash).not.toHaveBeenCalled();
            expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
            expect(trx.rollback).toHaveBeenCalledTimes(1);
            expect(trx.commit).not.toHaveBeenCalled();
        });

        it("should return 410 when the token was already used, changing no password (single-use, rule 1)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(reset({usedAt: new Date()}));

            await expect(service.reset(RAW, "brand-new-pw")).rejects.toBe(TokenExpiredOrUsedError);
            expect(userWriter.setPasswordHash).not.toHaveBeenCalled();
            expect(mockedRepo.markUsed).not.toHaveBeenCalled();
        });

        it("should return 410 for an expired token and leave the password unchanged (rule 2)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(
                reset({expiresAt: new Date(Date.now() - toMs("1h"))}),
            );

            await expect(service.reset(RAW, "brand-new-pw")).rejects.toBe(TokenExpiredOrUsedError);
            expect(userWriter.setPasswordHash).not.toHaveBeenCalled();
            expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
        });

        it("should collapse unknown, expired, and used to the IDENTICAL 410 error (no enumeration)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValueOnce(null);
            const unknown = await service.reset(RAW, "brand-new-pw").catch((e) => e);
            mockedRepo.findByTokenHash.mockResolvedValueOnce(reset({expiresAt: new Date(Date.now() - toMs("1h"))}));
            const expired = await service.reset(RAW, "brand-new-pw").catch((e) => e);
            mockedRepo.findByTokenHash.mockResolvedValueOnce(reset({usedAt: new Date()}));
            const used = await service.reset(RAW, "brand-new-pw").catch((e) => e);

            expect(unknown).toBe(TokenExpiredOrUsedError);
            expect(expired).toBe(TokenExpiredOrUsedError);
            expect(used).toBe(TokenExpiredOrUsedError);
            expect(unknown.statusCode).toBe(410);
            expect(unknown.code).toBe("TokenExpiredOrUsed");
        });

        it("should resolve the target user from the token row (not client input); an absent/soft-deleted owner → 410 (rule 10)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(reset({userId: 77}));
            userReader.findActiveById.mockResolvedValue(null);

            await expect(service.reset(RAW, "brand-new-pw")).rejects.toBe(TokenExpiredOrUsedError);
            expect(userReader.findActiveById).toHaveBeenCalledWith(77, trx);
            expect(userWriter.setPasswordHash).not.toHaveBeenCalled();
            expect(trx.rollback).toHaveBeenCalledTimes(1);
        });

        it("should store an argon2id hash produced by PasswordService, never the plaintext (rule 9 / §13.1)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(reset());
            userReader.findActiveById.mockResolvedValue(userEntity());

            await service.reset(RAW, "brand-new-pw");

            const [, storedHash] = userWriter.setPasswordHash.mock.calls[0];
            expect(storedHash).toBe(NEW_HASH);
            expect(storedHash).not.toBe("brand-new-pw");
        });

        it("should roll back the token consume AND the hash write when revokeAllForUser throws (rule 4 atomicity)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(reset());
            userReader.findActiveById.mockResolvedValue(userEntity());
            sessions.revokeAllForUser.mockRejectedValue(new Error("revoke failed"));

            await expect(service.reset(RAW, "brand-new-pw")).rejects.toThrow("revoke failed");
            expect(trx.rollback).toHaveBeenCalledTimes(1);
            expect(trx.commit).not.toHaveBeenCalled();
        });

        it("should look the token up by its SHA-256 hash, never by the raw token (rule 10 / §7)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(reset());
            userReader.findActiveById.mockResolvedValue(userEntity());

            await service.reset(RAW, "brand-new-pw");

            const [lookupArg] = mockedRepo.findByTokenHash.mock.calls[0];
            expect(lookupArg).toBe(hashToken(RAW));
            expect(lookupArg).not.toBe(RAW);
        });
    });

    describe("change", () => {
        it("should verify the current password, set the new hash, and revoke OTHER sessions keeping the caller's (rule 6)", async () => {
            userReader.findActiveById.mockResolvedValue(userEntity());

            await service.change(42, "current-pw", "brand-new-pw", "caller-raw-refresh");

            expect(password.verify).toHaveBeenCalledWith("$argon2id$v=19$old-hash", "current-pw");
            expect(password.hash).toHaveBeenCalledWith("brand-new-pw");
            expect(userWriter.setPasswordHash).toHaveBeenCalledWith(42, NEW_HASH, trx);
            expect(sessions.revokeAllExcept).toHaveBeenCalledWith(42, "caller-raw-refresh", trx);
            expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
            expect(trx.commit).toHaveBeenCalledTimes(1);
        });

        it("should throw 401 InvalidCredentials and make NO write on a wrong current password (rule 5)", async () => {
            userReader.findActiveById.mockResolvedValue(userEntity());
            password.verify.mockResolvedValue(false);

            await expect(
                service.change(42, "wrong-pw", "brand-new-pw", "caller-raw-refresh"),
            ).rejects.toBe(InvalidCredentialsError);

            expect(password.hash).not.toHaveBeenCalled();
            expect(userWriter.setPasswordHash).not.toHaveBeenCalled();
            expect(sessions.revokeAllExcept).not.toHaveBeenCalled();
            expect(mockDb.transaction).not.toHaveBeenCalled();
        });

        it("should throw 401 InvalidCredentials (defensively) when the caller's account is absent, with no write", async () => {
            userReader.findActiveById.mockResolvedValue(null);

            await expect(
                service.change(42, "current-pw", "brand-new-pw", "caller-raw-refresh"),
            ).rejects.toBe(InvalidCredentialsError);

            expect(password.verify).not.toHaveBeenCalled();
            expect(userWriter.setPasswordHash).not.toHaveBeenCalled();
        });

        it("should keep the acting session by passing the caller's raw refresh to revokeAllExcept (rule 6)", async () => {
            userReader.findActiveById.mockResolvedValue(userEntity({id: 7}));

            await service.change(7, "current-pw", "brand-new-pw", "my-session-token");

            const [userId, keepRaw] = sessions.revokeAllExcept.mock.calls[0];
            expect(userId).toBe(7);
            expect(keepRaw).toBe("my-session-token");
        });

        it("should revoke ALL other sessions (empty keep token) when the caller presents no refresh cookie", async () => {
            userReader.findActiveById.mockResolvedValue(userEntity());

            await service.change(42, "current-pw", "brand-new-pw", "");

            expect(sessions.revokeAllExcept).toHaveBeenCalledWith(42, "", trx);
        });

        it("should store an argon2id hash, never the plaintext new password (rule 9 / §13.1)", async () => {
            userReader.findActiveById.mockResolvedValue(userEntity());

            await service.change(42, "current-pw", "brand-new-pw", "caller-raw-refresh");

            const [, storedHash] = userWriter.setPasswordHash.mock.calls[0];
            expect(storedHash).toBe(NEW_HASH);
            expect(storedHash).not.toBe("brand-new-pw");
        });

        it("should roll back both the hash write and the revocation when revokeAllExcept throws (§8 atomicity)", async () => {
            userReader.findActiveById.mockResolvedValue(userEntity());
            sessions.revokeAllExcept.mockRejectedValue(new Error("revoke failed"));

            await expect(
                service.change(42, "current-pw", "brand-new-pw", "caller-raw-refresh"),
            ).rejects.toThrow("revoke failed");

            expect(trx.rollback).toHaveBeenCalledTimes(1);
            expect(trx.commit).not.toHaveBeenCalled();
        });

        it("should never log the plaintext passwords or the new hash (§13.1)", async () => {
            userReader.findActiveById.mockResolvedValue(userEntity());
            const infoSpy = jest.spyOn(logger, "info").mockImplementation(() => undefined);
            const warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => undefined);

            await service.change(42, "super-secret-current", "super-secret-new", "caller-raw-refresh");

            const logged = JSON.stringify([...infoSpy.mock.calls, ...warnSpy.mock.calls]);
            expect(logged).not.toContain("super-secret-current");
            expect(logged).not.toContain("super-secret-new");
            expect(logged).not.toContain(NEW_HASH);
            infoSpy.mockRestore();
            warnSpy.mockRestore();
        });
    });
});
