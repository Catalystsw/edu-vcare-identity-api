import type {Knex} from "knex";
import jwt from "jsonwebtoken";
import argon2 from "argon2";
import {env} from "../../../src/lib/config/env";
import {AuthService} from "../../../src/app/auth/service/auth.service";
import {PasswordService} from "../../../src/app/auth/service/password.service";
import * as userRepository from "../../../src/app/auth/repository/user.repository";
import {sendVerificationEmail} from "../../../src/app/auth/notification/verification-email.notifier";
import {UserEntity} from "../../../src/app/auth/entity/user.entity";
import {Role, Status, RegisterableRole} from "../../../src/app/auth/enums";
import {
    InvalidCredentialsError,
    EmailInUseError,
    UserNotFoundError,
} from "../../../src/app/auth/errors";
import type {EmailVerificationService} from "../../../src/app/email-verification/service/email-verification.service";
import type {SessionService} from "../../../src/app/sessions/service/session.service";
import type {RegisterRequestDto} from "../../../src/app/auth/dto/register-request.dto";
import type {LoginRequestDto} from "../../../src/app/auth/dto/login-request.dto";

// argon2 is native + slow; mock it so unit tests stay <100ms and deterministic (§12).
jest.mock("argon2", () => ({
    __esModule: true,
    default: {argon2id: 2, hash: jest.fn(), verify: jest.fn()},
}));
// The repository is a collaborator — the ONLY place it may be mocked is a unit test (§12).
jest.mock("../../../src/app/auth/repository/user.repository");
// The notification seam is system-external — mock it to assert the fire-and-forget hand-off.
jest.mock("../../../src/app/auth/notification/verification-email.notifier");

const mockedNotifier = sendVerificationEmail as jest.MockedFunction<typeof sendVerificationEmail>;

const mockedArgon2 = argon2 as unknown as {
    argon2id: number;
    hash: jest.Mock;
    verify: jest.Mock;
};
const mockedRepo = userRepository as jest.Mocked<typeof userRepository>;

/** Build a persisted-user entity with sane defaults. */
function userEntity(overrides: Partial<UserEntity> = {}): UserEntity {
    return new UserEntity({
        id: 42,
        publicId: "11111111-1111-1111-1111-111111111111",
        email: "user@example.com",
        phone: null,
        passwordHash: "argon2-hash",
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

function registerDto(overrides: Partial<RegisterRequestDto> = {}): RegisterRequestDto {
    return {
        email: "new@example.com",
        password: "supersecret",
        fullName: "New User",
        role: RegisterableRole.Patient,
        timezone: "UTC",
        locale: "en",
        ...overrides,
    } as RegisterRequestDto;
}

describe("AuthService", () => {
    let service: AuthService;
    let trx: {commit: jest.Mock; rollback: jest.Mock};
    let mockDb: Knex;
    let emailVerification: jest.Mocked<Pick<EmailVerificationService, "issue">>;
    let sessions: jest.Mocked<Pick<SessionService, "issue" | "revokeCurrent">>;

    beforeEach(() => {
        trx = {commit: jest.fn().mockResolvedValue(undefined), rollback: jest.fn().mockResolvedValue(undefined)};
        mockDb = {transaction: jest.fn().mockResolvedValue(trx)} as unknown as Knex;
        emailVerification = {issue: jest.fn().mockResolvedValue({rawToken: "raw", expiresAt: new Date()})};
        sessions = {
            issue: jest.fn().mockResolvedValue({rawToken: "raw-refresh", expiresAt: new Date()}),
            revokeCurrent: jest.fn().mockResolvedValue(undefined),
        };
        // Inject the REAL PasswordService: it is a thin wrapper over the (mocked) argon2,
        // so the argon2.hash/verify assertions below stay valid while AuthService now
        // delegates its hashing to the shared seam (behaviour-preserving extraction).
        service = new AuthService(
            mockDb,
            emailVerification as unknown as EmailVerificationService,
            sessions as unknown as SessionService,
            new PasswordService(),
        );
        mockedArgon2.hash.mockResolvedValue("argon2id$hash");
        mockedArgon2.verify.mockResolvedValue(true);
        mockedNotifier.mockReset();
        mockedNotifier.mockResolvedValue(undefined);
    });

    describe("register", () => {
        it("should hash the password with argon2id using env params when registering (rule 1)", async () => {
            mockedRepo.findByEmail.mockResolvedValue(null);
            mockedRepo.insert.mockResolvedValue(userEntity());

            await service.register(registerDto({password: "plaintext-pw"}));

            expect(mockedArgon2.hash).toHaveBeenCalledWith("plaintext-pw", {
                type: mockedArgon2.argon2id,
                memoryCost: env.argon2.memoryKib,
                timeCost: env.argon2.timeCost,
                parallelism: env.argon2.parallelism,
            });
        });

        it("should persist the argon2 hash and never the plaintext password (rule 1)", async () => {
            mockedRepo.findByEmail.mockResolvedValue(null);
            mockedRepo.insert.mockResolvedValue(userEntity());

            await service.register(registerDto({password: "plaintext-pw"}));

            const inserted = mockedRepo.insert.mock.calls[0][0];
            expect(inserted.password_hash).toBe("argon2id$hash");
            expect(JSON.stringify(inserted)).not.toContain("plaintext-pw");
        });

        it("should write status=pending and no email_verified_at regardless of input (rule 3)", async () => {
            mockedRepo.findByEmail.mockResolvedValue(null);
            mockedRepo.insert.mockResolvedValue(userEntity({status: Status.Pending}));

            await service.register(registerDto());

            const inserted = mockedRepo.insert.mock.calls[0][0];
            expect(inserted.status).toBe(Status.Pending);
            expect(inserted).not.toHaveProperty("email_verified_at");
        });

        it("should issue the verification token inside the same transaction then commit (rule 2)", async () => {
            mockedRepo.findByEmail.mockResolvedValue(null);
            mockedRepo.insert.mockResolvedValue(userEntity({id: 7}));

            await service.register(registerDto());

            expect(mockedRepo.insert).toHaveBeenCalledWith(expect.any(Object), trx);
            expect(emailVerification.issue).toHaveBeenCalledWith(7, trx);
            expect(trx.commit).toHaveBeenCalledTimes(1);
            expect(trx.rollback).not.toHaveBeenCalled();
        });

        it("should roll back and persist no user when token issuance throws (rule 2 atomicity)", async () => {
            mockedRepo.findByEmail.mockResolvedValue(null);
            mockedRepo.insert.mockResolvedValue(userEntity());
            emailVerification.issue.mockRejectedValue(new Error("issue failed"));

            await expect(service.register(registerDto())).rejects.toThrow("issue failed");

            expect(trx.rollback).toHaveBeenCalledTimes(1);
            expect(trx.commit).not.toHaveBeenCalled();
        });

        it("should reject with 409 EmailInUse when a live account already owns the email (rule 4)", async () => {
            mockedRepo.findByEmail.mockResolvedValue(userEntity());

            await expect(service.register(registerDto())).rejects.toBe(EmailInUseError);
            expect(mockedRepo.insert).not.toHaveBeenCalled();
        });

        it("should normalize the email to lower-case for both the uniqueness check and storage (case-insensitive)", async () => {
            mockedRepo.findByEmail.mockResolvedValue(null);
            mockedRepo.insert.mockResolvedValue(userEntity());

            await service.register(registerDto({email: "Sam@Example.COM"}));

            expect(mockedRepo.findByEmail).toHaveBeenCalledWith("sam@example.com");
            expect(mockedRepo.insert.mock.calls[0][0].email).toBe("sam@example.com");
        });

        it("should map a unique-violation from a concurrent insert to 409 EmailInUse (rule 4)", async () => {
            mockedRepo.findByEmail.mockResolvedValue(null);
            mockedRepo.insert.mockRejectedValue({code: "23505"});

            await expect(service.register(registerDto())).rejects.toBe(EmailInUseError);
            expect(trx.rollback).toHaveBeenCalledTimes(1);
        });

        it("should hand the captured raw token to the notifier AFTER commit (fire-and-forget)", async () => {
            const user = userEntity({id: 11});
            mockedRepo.findByEmail.mockResolvedValue(null);
            mockedRepo.insert.mockResolvedValue(user);
            emailVerification.issue.mockResolvedValue({rawToken: "verify-raw", expiresAt: new Date()});

            const result = await service.register(registerDto());

            expect(result).toBe(user);
            expect(trx.commit).toHaveBeenCalledTimes(1);
            expect(mockedNotifier).toHaveBeenCalledWith(user, "verify-raw");
        });

        it("should NOT dispatch the verification email when the transaction rolls back", async () => {
            mockedRepo.findByEmail.mockResolvedValue(null);
            mockedRepo.insert.mockResolvedValue(userEntity());
            emailVerification.issue.mockRejectedValue(new Error("issue failed"));

            await expect(service.register(registerDto())).rejects.toThrow("issue failed");

            expect(mockedNotifier).not.toHaveBeenCalled();
        });

        it("should still succeed when the fire-and-forget notifier rejects (never fails registration)", async () => {
            const user = userEntity();
            mockedRepo.findByEmail.mockResolvedValue(null);
            mockedRepo.insert.mockResolvedValue(user);
            mockedNotifier.mockRejectedValue(new Error("smtp down"));

            await expect(service.register(registerDto())).resolves.toBe(user);
        });
    });

    describe("login", () => {
        it("should return generic 401 and run a dummy verify when the email is unknown (rule 5)", async () => {
            mockedRepo.findByEmail.mockResolvedValue(null);

            await expect(
                service.login({email: "ghost@example.com", password: "whatever!!"} as LoginRequestDto, null),
            ).rejects.toBe(InvalidCredentialsError);

            // Timing equalisation: a verify still runs against the cached dummy hash.
            expect(mockedArgon2.verify).toHaveBeenCalledTimes(1);
            expect(sessions.issue).not.toHaveBeenCalled();
        });

        it("should return the identical generic 401 on a wrong password (rule 5 non-enumeration)", async () => {
            mockedRepo.findByEmail.mockResolvedValue(userEntity());
            mockedArgon2.verify.mockResolvedValue(false);

            const err = await service
                .login({email: "user@example.com", password: "wrongpass"} as LoginRequestDto, null)
                .catch((e) => e);

            expect(err).toBe(InvalidCredentialsError);
            expect(err.statusCode).toBe(401);
            expect(err.code).toBe("InvalidCredentials");
            expect(sessions.issue).not.toHaveBeenCalled();
        });

        it("should return an identical error body for unknown-email and wrong-password (rule 5)", async () => {
            mockedRepo.findByEmail.mockResolvedValueOnce(null);
            const unknown = await service
                .login({email: "ghost@example.com", password: "whatever!!"} as LoginRequestDto, null)
                .catch((e) => e);

            mockedRepo.findByEmail.mockResolvedValueOnce(userEntity());
            mockedArgon2.verify.mockResolvedValueOnce(false);
            const wrong = await service
                .login({email: "user@example.com", password: "whatever!!"} as LoginRequestDto, null)
                .catch((e) => e);

            expect(unknown.statusCode).toBe(wrong.statusCode);
            expect(unknown.code).toBe(wrong.code);
            expect(unknown.message).toBe(wrong.message);
        });

        it("should mint an access token carrying user_id/role/status and sub=internal id (rule 6)", async () => {
            const user = userEntity({id: 99, role: Role.Doctor, status: Status.Active});
            mockedRepo.findByEmail.mockResolvedValue(user);

            const result = await service.login(
                {email: "user@example.com", password: "supersecret"} as LoginRequestDto,
                null,
            );

            const decoded = jwt.verify(result.accessToken, env.jwt.accessPublicKey, {
                algorithms: ["RS256"],
            }) as jwt.JwtPayload;
            expect(decoded.sub).toBe("99");
            expect(decoded.user_id).toBe(99);
            expect(decoded.role).toBe(Role.Doctor);
            expect(decoded.status).toBe(Status.Active);
        });

        it("should look up the account case-insensitively so a case-variant email still logs in", async () => {
            const user = userEntity();
            mockedRepo.findByEmail.mockResolvedValue(user);

            await service.login(
                {email: "User@Example.COM", password: "supersecret"} as LoginRequestDto,
                null,
            );

            expect(mockedRepo.findByEmail).toHaveBeenCalledWith("user@example.com");
        });

        it("should issue the first refresh session via the sessions seam with the device info (rule 7)", async () => {
            const user = userEntity({id: 5});
            mockedRepo.findByEmail.mockResolvedValue(user);

            const result = await service.login(
                {email: "user@example.com", password: "supersecret"} as LoginRequestDto,
                "Mozilla/5.0",
            );

            expect(sessions.issue).toHaveBeenCalledWith(5, "Mozilla/5.0");
            expect(result.refresh.rawToken).toBe("raw-refresh");
        });

        it("should let a pending account log in normally (rule 12 allow-list)", async () => {
            mockedRepo.findByEmail.mockResolvedValue(userEntity({status: Status.Pending}));

            const result = await service.login(
                {email: "user@example.com", password: "supersecret"} as LoginRequestDto,
                null,
            );

            expect(result.user.status).toBe(Status.Pending);
            expect(sessions.issue).toHaveBeenCalledTimes(1);
        });

        it("should block a suspended account with 401 and write NO session (rule 12)", async () => {
            mockedRepo.findByEmail.mockResolvedValue(userEntity({status: Status.Suspended}));

            await expect(
                service.login({email: "user@example.com", password: "supersecret"} as LoginRequestDto, null),
            ).rejects.toBe(InvalidCredentialsError);
            expect(sessions.issue).not.toHaveBeenCalled();
        });

        it("should block a rejected account with 401 and write NO session (rule 12)", async () => {
            mockedRepo.findByEmail.mockResolvedValue(userEntity({status: Status.Rejected}));

            await expect(
                service.login({email: "user@example.com", password: "supersecret"} as LoginRequestDto, null),
            ).rejects.toBe(InvalidCredentialsError);
            expect(sessions.issue).not.toHaveBeenCalled();
        });
    });

    describe("logout", () => {
        it("should revoke exactly the presented session's refresh token (rule 8)", async () => {
            await service.logout("raw-refresh-token");
            expect(sessions.revokeCurrent).toHaveBeenCalledWith("raw-refresh-token");
        });

        it("should succeed idempotently when the refresh token is empty/dead (rule 8)", async () => {
            await expect(service.logout("")).resolves.toBeUndefined();
            expect(sessions.revokeCurrent).toHaveBeenCalledWith("");
        });
    });

    describe("getMe", () => {
        it("should load the profile by the caller's own internal id only (rule 9)", async () => {
            const user = userEntity({id: 33});
            mockedRepo.findById.mockResolvedValue(user);

            const result = await service.getMe(33);

            expect(mockedRepo.findById).toHaveBeenCalledWith(33);
            expect(result).toBe(user);
        });

        it("should throw 404 UserNotFound when the id resolves to no live row", async () => {
            mockedRepo.findById.mockResolvedValue(null);
            await expect(service.getMe(1)).rejects.toBe(UserNotFoundError);
        });
    });

    describe("updateMe", () => {
        it("should map only profile fields to snake_case and never role/status/email (rule 10)", async () => {
            mockedRepo.updateById.mockResolvedValue(userEntity());

            await service.updateMe(1, {fullName: "Renamed", phone: "+100", avatarUrl: null});

            const [id, row] = mockedRepo.updateById.mock.calls[0];
            expect(id).toBe(1);
            expect(row).toEqual({full_name: "Renamed", phone: "+100", avatar_url: null});
            expect(row).not.toHaveProperty("role");
            expect(row).not.toHaveProperty("status");
            expect(row).not.toHaveProperty("email");
        });

        it("should return the updated entity (updated_at bumped by the repository) (rule 11)", async () => {
            const updated = userEntity({updatedAt: new Date("2026-08-01T00:00:00Z")});
            mockedRepo.updateById.mockResolvedValue(updated);

            const result = await service.updateMe(1, {fullName: "Renamed"});

            expect(result.updatedAt.toISOString()).toBe("2026-08-01T00:00:00.000Z");
        });

        it("should throw 404 UserNotFound when the row is gone", async () => {
            mockedRepo.updateById.mockResolvedValue(null);
            await expect(service.updateMe(1, {fullName: "Renamed"})).rejects.toBe(UserNotFoundError);
        });
    });
});
