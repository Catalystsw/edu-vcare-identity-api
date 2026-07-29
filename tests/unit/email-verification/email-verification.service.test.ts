import type {Knex} from "knex";
import {EmailVerificationService, EMAIL_VERIFICATION_TTL} from "../../../src/app/email-verification/service/email-verification.service";
import * as emailVerificationRepository from "../../../src/app/email-verification/repository/email-verification.repository";
import {sendVerificationEmail} from "../../../src/app/email-verification/notification/verification-email.notifier";
import {EmailVerificationEntity} from "../../../src/app/email-verification/entity/email-verification.entity";
import {TokenExpiredOrUsedError} from "../../../src/app/email-verification/errors";
import {UserEntity} from "../../../src/app/auth/entity/user.entity";
import {Role, Status} from "../../../src/app/auth/enums";
import type {UserReaderService} from "../../../src/app/auth/service/user-reader.service";
import type {UserWriterService} from "../../../src/app/auth/service/user-writer.service";
import {hashToken} from "../../../src/pkg/crypto/token";
import {addTime, toMs} from "../../../src/pkg/utils/time";
import {logger} from "../../../src/lib/logger/logger";

/**
 * Unit: EmailVerificationService in isolation (§12) — the repository, both `auth`
 * seams, the DB transaction, and the fire-and-forget notifier are mocked (the ONLY
 * place mocks are allowed). Covers every §4 business rule. Postgres/Redis are never
 * touched here; the real DB/HTTP wiring is exercised by the integration suite.
 */

// The repository + the notifier are collaborators — mockable ONLY in a unit test (§12).
jest.mock("../../../src/app/email-verification/repository/email-verification.repository");
jest.mock("../../../src/app/email-verification/notification/verification-email.notifier");
// generateToken is random; pin it so we can assert the stored hash / notifier payload
// deterministically. hashToken stays REAL so "stored == SHA-256(raw)" is a real check.
jest.mock("../../../src/pkg/crypto/token", () => {
    const actual = jest.requireActual("../../../src/pkg/crypto/token");
    return {...actual, generateToken: jest.fn(() => "fixed-raw-token")};
});

const mockedRepo = emailVerificationRepository as jest.Mocked<typeof emailVerificationRepository>;
const mockedNotifier = sendVerificationEmail as jest.MockedFunction<typeof sendVerificationEmail>;

const RAW = "fixed-raw-token";

/** Outstanding, non-expired verification row by default. */
function verification(overrides: Partial<EmailVerificationEntity> = {}): EmailVerificationEntity {
    return new EmailVerificationEntity({
        id: 10,
        userId: 42,
        token: hashToken(RAW),
        expiresAt: addTime(new Date(), "1h"),
        verifiedAt: null,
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
        passwordHash: "argon2id$hash",
        fullName: "Test User",
        avatarUrl: null,
        role: Role.Patient,
        status: Status.Pending,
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

describe("EmailVerificationService", () => {
    let service: EmailVerificationService;
    let trx: {commit: jest.Mock; rollback: jest.Mock};
    let mockDb: Knex;
    let userReader: jest.Mocked<Pick<UserReaderService, "findActiveById" | "findLiveByEmail">>;
    let userWriter: jest.Mocked<Pick<UserWriterService, "markEmailVerified">>;

    beforeEach(() => {
        trx = {
            commit: jest.fn().mockResolvedValue(undefined),
            rollback: jest.fn().mockResolvedValue(undefined),
        };
        mockDb = {transaction: jest.fn().mockResolvedValue(trx)} as unknown as Knex;
        userReader = {findActiveById: jest.fn(), findLiveByEmail: jest.fn()};
        userWriter = {markEmailVerified: jest.fn().mockResolvedValue(undefined)};
        service = new EmailVerificationService(
            mockDb,
            userReader as unknown as UserReaderService,
            userWriter as unknown as UserWriterService,
        );

        mockedRepo.insert.mockResolvedValue(undefined);
        mockedRepo.findByTokenHash.mockResolvedValue(null);
        mockedRepo.markVerified.mockResolvedValue(1);
        mockedRepo.deleteOutstandingForUser.mockResolvedValue(1);
        mockedNotifier.mockResolvedValue(undefined);
    });

    describe("verify", () => {
        it("should consume the token and set email_verified via the writer, then commit, when the token is valid (rule 3)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(verification());
            userReader.findActiveById
                .mockResolvedValueOnce(userEntity())
                .mockResolvedValueOnce(userEntity({emailVerifiedAt: new Date()}));

            const result = await service.verify(RAW);

            expect(mockedRepo.markVerified).toHaveBeenCalledWith(10, trx);
            expect(userWriter.markEmailVerified).toHaveBeenCalledWith(42, trx);
            expect(trx.commit).toHaveBeenCalledTimes(1);
            expect(trx.rollback).not.toHaveBeenCalled();
            expect(result.emailVerifiedAt).not.toBeNull();
        });

        it("should compose the lookup, the user read, and both writes into the SAME service-owned transaction (rule 6 / §8)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(verification());
            userReader.findActiveById.mockResolvedValue(userEntity());

            await service.verify(RAW);

            expect(mockedRepo.findByTokenHash).toHaveBeenCalledWith(hashToken(RAW), trx);
            expect(userReader.findActiveById).toHaveBeenCalledWith(42, trx);
            expect(mockedRepo.markVerified).toHaveBeenCalledWith(10, trx);
            expect(userWriter.markEmailVerified).toHaveBeenCalledWith(42, trx);
        });

        it("should look the token up by its SHA-256 hash, never by the raw token (rule 11)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(verification());
            userReader.findActiveById.mockResolvedValue(userEntity());

            await service.verify(RAW);

            const [lookupArg] = mockedRepo.findByTokenHash.mock.calls[0];
            expect(lookupArg).toBe(hashToken(RAW));
            expect(lookupArg).not.toBe(RAW);
        });

        it("should never change status — a pending user stays pending after verifying (rule 4)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(verification());
            userReader.findActiveById.mockResolvedValue(userEntity({status: Status.Pending}));

            const result = await service.verify(RAW);

            expect(result.status).toBe(Status.Pending);
            // The only write to `users` is markEmailVerified — there is no status seam to call.
            expect(userWriter.markEmailVerified).toHaveBeenCalledTimes(1);
        });

        it("should return 410 and roll back with no writes when the token is unknown (rule 1)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(null);

            await expect(service.verify(RAW)).rejects.toBe(TokenExpiredOrUsedError);
            expect(mockedRepo.markVerified).not.toHaveBeenCalled();
            expect(userWriter.markEmailVerified).not.toHaveBeenCalled();
            expect(trx.rollback).toHaveBeenCalledTimes(1);
            expect(trx.commit).not.toHaveBeenCalled();
        });

        it("should return 410 when the token was already consumed (verified_at set) (rule 1)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(verification({verifiedAt: new Date()}));

            await expect(service.verify(RAW)).rejects.toBe(TokenExpiredOrUsedError);
            expect(mockedRepo.markVerified).not.toHaveBeenCalled();
            expect(userWriter.markEmailVerified).not.toHaveBeenCalled();
        });

        it("should return 410 for an expired token and never mark the email verified (rule 2)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(
                verification({expiresAt: new Date(Date.now() - toMs("1h"))}),
            );

            await expect(service.verify(RAW)).rejects.toBe(TokenExpiredOrUsedError);
            expect(userWriter.markEmailVerified).not.toHaveBeenCalled();
        });

        it("should collapse unknown, expired, and consumed to the IDENTICAL 410 error (no enumeration)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValueOnce(null);
            const unknown = await service.verify(RAW).catch((e) => e);
            mockedRepo.findByTokenHash.mockResolvedValueOnce(verification({expiresAt: new Date(Date.now() - toMs("1h"))}));
            const expired = await service.verify(RAW).catch((e) => e);
            mockedRepo.findByTokenHash.mockResolvedValueOnce(verification({verifiedAt: new Date()}));
            const consumed = await service.verify(RAW).catch((e) => e);

            expect(unknown).toBe(TokenExpiredOrUsedError);
            expect(expired).toBe(TokenExpiredOrUsedError);
            expect(consumed).toBe(TokenExpiredOrUsedError);
            expect(unknown.statusCode).toBe(410);
            expect(unknown.code).toBe("TokenExpiredOrUsed");
        });

        it("should return 410 (defensively) when the token's owner is absent/soft-deleted", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(verification());
            userReader.findActiveById.mockResolvedValue(null);

            await expect(service.verify(RAW)).rejects.toBe(TokenExpiredOrUsedError);
            expect(mockedRepo.markVerified).not.toHaveBeenCalled();
            expect(trx.rollback).toHaveBeenCalledTimes(1);
        });

        it("should roll back BOTH writes (token + user) when the user write throws (rule 3 atomicity)", async () => {
            mockedRepo.findByTokenHash.mockResolvedValue(verification());
            userReader.findActiveById.mockResolvedValue(userEntity());
            userWriter.markEmailVerified.mockRejectedValue(new Error("user write failed"));

            await expect(service.verify(RAW)).rejects.toThrow("user write failed");
            expect(trx.rollback).toHaveBeenCalledTimes(1);
            expect(trx.commit).not.toHaveBeenCalled();
        });

        it("should consume the token but NOT re-write an already-verified user, returning 200 no-op (rule 5)", async () => {
            const already = userEntity({emailVerifiedAt: new Date("2026-07-01T00:00:00Z")});
            mockedRepo.findByTokenHash.mockResolvedValue(verification());
            userReader.findActiveById.mockResolvedValue(already);

            const result = await service.verify(RAW);

            expect(mockedRepo.markVerified).toHaveBeenCalledWith(10, trx);
            expect(userWriter.markEmailVerified).not.toHaveBeenCalled();
            expect(trx.commit).toHaveBeenCalledTimes(1);
            expect(result).toBe(already);
        });
    });

    describe("resend", () => {
        it("should no-op (no trx, no issue, no notify) for an unknown email — no enumeration (rule 8)", async () => {
            userReader.findLiveByEmail.mockResolvedValue(null);

            await expect(service.resend("ghost@example.com")).resolves.toBeUndefined();
            expect(mockDb.transaction).not.toHaveBeenCalled();
            expect(mockedRepo.deleteOutstandingForUser).not.toHaveBeenCalled();
            expect(mockedRepo.insert).not.toHaveBeenCalled();
            expect(mockedNotifier).not.toHaveBeenCalled();
        });

        it("should no-op (no delete, no insert, no notify) for an already-verified account (rule 9)", async () => {
            userReader.findLiveByEmail.mockResolvedValue(userEntity({emailVerifiedAt: new Date()}));

            await expect(service.resend("user@example.com")).resolves.toBeUndefined();
            expect(mockedRepo.deleteOutstandingForUser).not.toHaveBeenCalled();
            expect(mockedRepo.insert).not.toHaveBeenCalled();
            expect(mockedNotifier).not.toHaveBeenCalled();
        });

        it("should delete the prior outstanding token then issue a fresh one in ONE trx and notify (rule 7)", async () => {
            userReader.findLiveByEmail.mockResolvedValue(userEntity());

            await service.resend("user@example.com");
            await flushMicrotasks();

            expect(mockedRepo.deleteOutstandingForUser).toHaveBeenCalledWith(42, trx);
            expect(mockedRepo.insert).toHaveBeenCalledWith(expect.any(Object), trx);
            expect(trx.commit).toHaveBeenCalledTimes(1);
            expect(mockedNotifier).toHaveBeenCalledWith(expect.objectContaining({id: 42}), RAW);
        });

        it("should store ONLY the SHA-256 hash of the new token, never the raw token (rule 11)", async () => {
            userReader.findLiveByEmail.mockResolvedValue(userEntity());

            await service.resend("user@example.com");

            const inserted = mockedRepo.insert.mock.calls[0][0];
            expect(inserted.token).toBe(hashToken(RAW));
            expect(inserted.token).not.toBe(RAW);
        });

        it("should return an identical (void/200) result for unknown, unverified, and verified inputs (no enumeration, rule 8)", async () => {
            userReader.findLiveByEmail.mockResolvedValueOnce(null);
            const unknown = await service.resend("ghost@example.com");
            userReader.findLiveByEmail.mockResolvedValueOnce(userEntity());
            const unverified = await service.resend("user@example.com");
            userReader.findLiveByEmail.mockResolvedValueOnce(userEntity({emailVerifiedAt: new Date()}));
            const verified = await service.resend("done@example.com");

            expect(unknown).toBeUndefined();
            expect(unverified).toBeUndefined();
            expect(verified).toBeUndefined();
        });

        it("should still commit and return 200 when the notifier throws, logging WITHOUT the raw token (rule 12)", async () => {
            userReader.findLiveByEmail.mockResolvedValue(userEntity());
            mockedNotifier.mockRejectedValue(new Error("smtp down"));
            const warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => undefined);

            await expect(service.resend("user@example.com")).resolves.toBeUndefined();
            await flushMicrotasks();

            expect(trx.commit).toHaveBeenCalledTimes(1);
            expect(warnSpy).toHaveBeenCalledTimes(1);
            const logged = JSON.stringify(warnSpy.mock.calls[0]);
            expect(logged).not.toContain(RAW);
            warnSpy.mockRestore();
        });
    });

    describe("issue", () => {
        it(`should stamp expires_at ~${EMAIL_VERIFICATION_TTL} out and return the raw token (rule 10)`, async () => {
            const before = Date.now();
            const issued = await service.issue(42);
            const after = Date.now();

            const inserted = mockedRepo.insert.mock.calls[0][0];
            const expiresMs = inserted.expires_at.getTime();
            expect(expiresMs).toBeGreaterThanOrEqual(before + toMs(EMAIL_VERIFICATION_TTL) - 1000);
            expect(expiresMs).toBeLessThanOrEqual(after + toMs(EMAIL_VERIFICATION_TTL) + 1000);
            expect(issued.rawToken).toBe(RAW);
        });

        it("should persist only the SHA-256 hash — the raw token is returned, never stored in the clear (rule 11)", async () => {
            const issued = await service.issue(42);

            const inserted = mockedRepo.insert.mock.calls[0][0];
            expect(inserted.token).toBe(hashToken(RAW));
            expect(inserted.user_id).toBe(42);
            expect(issued.rawToken).toBe(RAW);
        });
    });
});
