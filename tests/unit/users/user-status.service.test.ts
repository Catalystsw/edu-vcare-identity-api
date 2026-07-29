import type {Knex} from "knex";
import {UserStatusService} from "../../../src/app/users/service/user-status.service";
import * as userRepository from "../../../src/app/auth/repository/user.repository";
import * as statusEventRepository from "../../../src/app/users/repository/user-status-event.repository";
import {UserEntity} from "../../../src/app/auth/entity/user.entity";
import {Role, Status} from "../../../src/app/auth/enums";
import {UserNotFoundError, InvalidStatusTransitionError} from "../../../src/app/users/errors";
import type {SessionService} from "../../../src/app/sessions/service/session.service";
import type {UserReaderService} from "../../../src/app/auth/service/user-reader.service";

// Repositories are collaborators — the ONLY place they may be mocked is a unit test (§12).
jest.mock("../../../src/app/auth/repository/user.repository");
jest.mock("../../../src/app/users/repository/user-status-event.repository");

const mockedUserRepo = userRepository as jest.Mocked<typeof userRepository>;
const mockedEventRepo = statusEventRepository as jest.Mocked<typeof statusEventRepository>;

function userEntity(overrides: Partial<UserEntity> = {}): UserEntity {
    return new UserEntity({
        id: 42,
        publicId: "99999999-9999-9999-9999-999999999999",
        email: "user@example.com",
        phone: null,
        passwordHash: "argon2id$hash",
        fullName: "Test User",
        avatarUrl: null,
        role: Role.Doctor,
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

describe("UserStatusService.changeStatus (shared seam — §4.1)", () => {
    let service: UserStatusService;
    let sessions: jest.Mocked<Pick<SessionService, "revokeAllForUser">>;
    let userReader: jest.Mocked<Pick<UserReaderService, "findActiveByIdForUpdate">>;
    let trx: {commit: jest.Mock; rollback: jest.Mock};
    let conn: Knex;

    beforeEach(() => {
        jest.clearAllMocks();
        trx = {commit: jest.fn().mockResolvedValue(undefined), rollback: jest.fn().mockResolvedValue(undefined)};
        conn = {transaction: jest.fn().mockResolvedValue(trx)} as unknown as Knex;
        sessions = {revokeAllForUser: jest.fn().mockResolvedValue(0)};
        userReader = {findActiveByIdForUpdate: jest.fn()};
        service = new UserStatusService(
            sessions as unknown as SessionService,
            userReader as unknown as UserReaderService,
        );
        mockedUserRepo.updateStatus.mockResolvedValue(1);
        mockedEventRepo.insertStatusEvent.mockResolvedValue(undefined as never);
    });

    describe("suspension revokes ALL sessions atomically + one audit row (rules 4 & 5)", () => {
        it("should revoke every session AND write one audit row in the SAME trx as the status flip", async () => {
            userReader.findActiveByIdForUpdate.mockResolvedValue(userEntity({status: Status.Active}));

            const result = await service.changeStatus(42, Status.Suspended, "policy breach", "admin-public-id", "public", conn);

            // status flip, revoke-all, and audit insert all run inside the SAME trx
            expect(mockedUserRepo.updateStatus).toHaveBeenCalledWith(42, Status.Suspended, trx);
            expect(sessions.revokeAllForUser).toHaveBeenCalledWith(42, trx);
            const [row, insertConn] = mockedEventRepo.insertStatusEvent.mock.calls[0];
            expect(insertConn).toBe(trx);
            // exactly one audit row with correct fields (rule 5)
            expect(mockedEventRepo.insertStatusEvent).toHaveBeenCalledTimes(1);
            expect(row).toEqual({
                user_id: 42,
                from_status: Status.Active,
                to_status: Status.Suspended,
                reason: "policy breach",
                actor: "admin-public-id",
                source: "public",
            });
            // committed once, never rolled back; returns the post-transition entity
            expect(trx.commit).toHaveBeenCalledTimes(1);
            expect(trx.rollback).not.toHaveBeenCalled();
            expect(result.status).toBe(Status.Suspended);
            expect(result.id).toBe(42);
        });

        it("should roll back and persist NOTHING when the audit insert fails (all-or-nothing)", async () => {
            userReader.findActiveByIdForUpdate.mockResolvedValue(userEntity({status: Status.Active}));
            mockedEventRepo.insertStatusEvent.mockRejectedValueOnce(new Error("insert failed"));

            await expect(
                service.changeStatus(42, Status.Suspended, null, "admin-public-id", "public", conn),
            ).rejects.toThrow("insert failed");

            expect(trx.rollback).toHaveBeenCalledTimes(1);
            expect(trx.commit).not.toHaveBeenCalled();
        });

        it("should roll back the status flip if revoke-all fails (revoke + flip are atomic)", async () => {
            userReader.findActiveByIdForUpdate.mockResolvedValue(userEntity({status: Status.Active}));
            sessions.revokeAllForUser.mockRejectedValueOnce(new Error("redis/db down"));

            await expect(
                service.changeStatus(42, Status.Suspended, null, "admin-public-id", "public", conn),
            ).rejects.toThrow("redis/db down");

            expect(trx.rollback).toHaveBeenCalledTimes(1);
            expect(trx.commit).not.toHaveBeenCalled();
            expect(mockedEventRepo.insertStatusEvent).not.toHaveBeenCalled();
        });
    });

    describe("non-suspend transitions never touch sessions (rule 4)", () => {
        it("should NOT call revokeAllForUser when activating a pending account, still writing one audit row", async () => {
            userReader.findActiveByIdForUpdate.mockResolvedValue(userEntity({status: Status.Pending}));

            await service.changeStatus(42, Status.Active, "approved", "care-service", "internal", conn);

            expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
            expect(mockedUserRepo.updateStatus).toHaveBeenCalledWith(42, Status.Active, trx);
            const [row] = mockedEventRepo.insertStatusEvent.mock.calls[0];
            expect(row).toEqual({
                user_id: 42,
                from_status: Status.Pending,
                to_status: Status.Active,
                reason: "approved",
                actor: "care-service",
                source: "internal",
            });
            expect(trx.commit).toHaveBeenCalledTimes(1);
        });

        it("should carry actor/source verbatim from the CALLER (server-resolved, rule 9) — internal path", async () => {
            userReader.findActiveByIdForUpdate.mockResolvedValue(userEntity({status: Status.Pending}));

            await service.changeStatus(7, Status.Rejected, "not eligible", "care-service", "internal", conn);

            const [row] = mockedEventRepo.insertStatusEvent.mock.calls[0];
            expect(row.actor).toBe("care-service");
            expect(row.source).toBe("internal");
        });
    });

    describe("same-status no-op → 400, nothing written (rule 6)", () => {
        it("should read the target UNDER A ROW LOCK, throw InvalidStatusTransition, and roll back", async () => {
            userReader.findActiveByIdForUpdate.mockResolvedValue(userEntity({status: Status.Active}));

            await expect(
                service.changeStatus(42, Status.Active, null, "admin-public-id", "public", conn),
            ).rejects.toBe(InvalidStatusTransitionError);

            // The read + no-op check happen INSIDE the trx (locked read) so a concurrent
            // identical transition cannot slip past the guard on a stale status.
            expect(conn.transaction).toHaveBeenCalledTimes(1);
            expect(userReader.findActiveByIdForUpdate).toHaveBeenCalledWith(42, trx);
            expect(trx.rollback).toHaveBeenCalledTimes(1);
            expect(trx.commit).not.toHaveBeenCalled();
            expect(mockedUserRepo.updateStatus).not.toHaveBeenCalled();
            expect(mockedEventRepo.insertStatusEvent).not.toHaveBeenCalled();
            expect(sessions.revokeAllForUser).not.toHaveBeenCalled();
        });
    });

    describe("absent/soft-deleted target → 404 (rule 7)", () => {
        it("should read the target FOR UPDATE inside the trx, throw UserNotFound, and roll back", async () => {
            userReader.findActiveByIdForUpdate.mockResolvedValue(null);

            await expect(
                service.changeStatus(12345, Status.Suspended, null, "admin-public-id", "public", conn),
            ).rejects.toBe(UserNotFoundError);

            expect(userReader.findActiveByIdForUpdate).toHaveBeenCalledWith(12345, trx);
            expect(trx.rollback).toHaveBeenCalledTimes(1);
            expect(trx.commit).not.toHaveBeenCalled();
            expect(mockedUserRepo.updateStatus).not.toHaveBeenCalled();
            expect(mockedEventRepo.insertStatusEvent).not.toHaveBeenCalled();
        });
    });

    describe("locked read (concurrency — rules 4–7)", () => {
        it("should load the target with findActiveByIdForUpdate (FOR UPDATE) INSIDE the trx, not before it", async () => {
            userReader.findActiveByIdForUpdate.mockResolvedValue(userEntity({status: Status.Active}));

            await service.changeStatus(42, Status.Suspended, null, "admin-public-id", "public", conn);

            // The lock is taken on the trx connection (not the outer `conn`) so it is held for
            // the whole transition and released at commit — serializing concurrent transitions.
            expect(userReader.findActiveByIdForUpdate).toHaveBeenCalledWith(42, trx);
        });
    });
});
