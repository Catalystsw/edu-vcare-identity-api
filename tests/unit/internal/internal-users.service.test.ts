import type {Request, Response, NextFunction} from "express";
import {InternalUsersService} from "../../../src/app/internal/service/internal-users.service";
import {InternalUsersController} from "../../../src/app/internal/controller/internal-users.controller";
import * as userRepository from "../../../src/app/auth/repository/user.repository";
import {UserEntity} from "../../../src/app/auth/entity/user.entity";
import {Role, Status} from "../../../src/app/auth/enums";
import type {UserStatusService} from "../../../src/app/users/service/user-status.service";

// Repositories are collaborators — the ONLY place they may be mocked is a unit test (§12).
jest.mock("../../../src/app/auth/repository/user.repository");

const mockedUserRepo = userRepository as jest.Mocked<typeof userRepository>;

function userEntity(overrides: Partial<UserEntity> = {}): UserEntity {
    return new UserEntity({
        id: 1,
        publicId: "pub-1",
        email: "u@example.com",
        phone: null,
        passwordHash: "argon2id$SECRET",
        fullName: "U",
        avatarUrl: null,
        role: Role.Doctor,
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

describe("InternalUsersService", () => {
    let service: InternalUsersService;
    let userStatus: jest.Mocked<Pick<UserStatusService, "changeStatus">>;

    beforeEach(() => {
        jest.clearAllMocks();
        userStatus = {changeStatus: jest.fn()};
        service = new InternalUsersService(userStatus as unknown as UserStatusService);
    });

    describe("hydrate — one query, no N+1 (rule 8)", () => {
        it("calls userRepository.findByIds ONCE with the full id array, never per-id", async () => {
            const ids = [1, 2, 3, 4, 5];
            mockedUserRepo.findByIds.mockResolvedValue(ids.map((id) => userEntity({id})));

            const result = await service.hydrate(ids);

            expect(mockedUserRepo.findByIds).toHaveBeenCalledTimes(1);
            expect(mockedUserRepo.findByIds).toHaveBeenCalledWith(ids);
            expect(result).toHaveLength(5);
        });
    });

    describe("missing ids are absent, degrade-tolerant (rule 9)", () => {
        it("returns only the live users found; no error for a partially-missing batch", async () => {
            mockedUserRepo.findByIds.mockResolvedValue([userEntity({id: 1})]); // 999999 absent

            const result = await service.hydrate([1, 999999]);

            expect(result).toHaveLength(1);
            expect(result[0].id).toBe(1);
        });
    });

    describe("setStatus delegates with fixed actor/source (rule 11)", () => {
        it("calls changeStatus(id, status, reason, 'care-service', 'internal') — constants, not client-derived", async () => {
            userStatus.changeStatus.mockResolvedValue(userEntity({id: 42, status: Status.Suspended}));

            await service.setStatus(42, Status.Suspended, "policy breach");

            expect(userStatus.changeStatus).toHaveBeenCalledWith(
                42,
                Status.Suspended,
                "policy breach",
                "care-service",
                "internal",
            );
        });

        it("passes a null reason through unchanged", async () => {
            userStatus.changeStatus.mockResolvedValue(userEntity({id: 7, status: Status.Active}));

            await service.setStatus(7, Status.Active, null);

            expect(userStatus.changeStatus).toHaveBeenCalledWith(7, Status.Active, null, "care-service", "internal");
        });
    });
});

/**
 * Controller-level: the target of a status change is the PATH id ONLY — a caller-supplied
 * X-User-Id header is never an authorization input (§14, rule 10).
 */
describe("InternalUsersController.updateStatus — never trusts X-User-Id (rule 10)", () => {
    function mockRes(): Response {
        return {status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis()} as unknown as Response;
    }

    it("uses req.params.id (42), ignoring an X-User-Id: 7 header", async () => {
        const internalUsers = {
            hydrate: jest.fn(),
            setStatus: jest.fn().mockResolvedValue(userEntity({id: 42, status: Status.Suspended})),
        };
        const controller = new InternalUsersController(internalUsers as unknown as InternalUsersService);

        const req = {
            params: {id: "42"},
            body: {status: "suspended", reason: "breach"},
            header: (name: string) => (name.toLowerCase() === "x-user-id" ? "7" : undefined),
            query: {},
        } as unknown as Request;
        const next = jest.fn() as unknown as NextFunction;

        await controller.updateStatus(req, mockRes(), next);

        expect(next).not.toHaveBeenCalled();
        // target is the path id (42), never the forged header (7)
        expect(internalUsers.setStatus).toHaveBeenCalledWith(42, "suspended", "breach");
        expect(internalUsers.setStatus).not.toHaveBeenCalledWith(7, expect.anything(), expect.anything());
    });
});
