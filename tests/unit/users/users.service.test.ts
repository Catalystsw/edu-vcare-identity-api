import {UsersService} from "../../../src/app/users/service/users.service";
import * as userRepository from "../../../src/app/auth/repository/user.repository";
import {decodeKeysetCursor} from "../../../src/lib/http/pagination/keyset-cursor";
import {UserResponseDto} from "../../../src/app/auth/dto/user-response.dto";
import {UserEntity} from "../../../src/app/auth/entity/user.entity";
import {Role, Status} from "../../../src/app/auth/enums";
import {ForbiddenError} from "../../../src/lib/auth/errors";
import {UserNotFoundError} from "../../../src/app/users/errors";
import type {PaginationParams} from "../../../src/lib/http/pagination/cursor-pagination";
import type {ListUsersRow} from "../../../src/app/auth/types";
import type {AuthUser} from "../../../src/lib/types/express";

jest.mock("../../../src/app/auth/repository/user.repository");

const mockedUserRepo = userRepository as jest.Mocked<typeof userRepository>;

function userEntity(overrides: Partial<UserEntity> = {}): UserEntity {
    return new UserEntity({
        id: 42,
        publicId: "99999999-9999-9999-9999-999999999999",
        email: "user@example.com",
        phone: null,
        passwordHash: "argon2id$hash",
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

/** A `listUsers` repo row: entity + the RAW full-precision `created_at` string for the cursor. */
function listRow(entity: UserEntity, createdAtCursor: string): ListUsersRow {
    return {entity, createdAtCursor};
}

function authUser(overrides: Partial<AuthUser> = {}): AuthUser {
    return {userId: "42", role: "patient", status: "active", ...overrides};
}

function params(overrides: Partial<PaginationParams> = {}): PaginationParams {
    return {limit: 20, sortBy: "created_at", sortOrder: "desc", ...overrides};
}

describe("UsersService", () => {
    let service: UsersService;

    beforeEach(() => {
        jest.clearAllMocks();
        service = new UsersService();
    });

    describe("getById — owner-or-admin (rule 2)", () => {
        it("should let an owner read their OWN profile (caller.userId === :id)", async () => {
            mockedUserRepo.findById.mockResolvedValue(userEntity({id: 42}));

            const result = await service.getById(authUser({userId: "42", role: "patient"}), 42);

            expect(result.id).toBe(42);
            expect(mockedUserRepo.findById).toHaveBeenCalledWith(42, expect.anything());
        });

        it("should let an admin read ANY live user", async () => {
            mockedUserRepo.findById.mockResolvedValue(userEntity({id: 7}));

            const result = await service.getById(authUser({userId: "1", role: "admin"}), 7);

            expect(result.id).toBe(7);
        });

        it("should 403 a non-owner non-admin BEFORE any existence read (ids not enumerable)", async () => {
            await expect(service.getById(authUser({userId: "42", role: "patient"}), 99)).rejects.toBe(ForbiddenError);
            expect(mockedUserRepo.findById).not.toHaveBeenCalled();
        });

        it("should 404 an owner whose row is gone (soft-deleted account, live token)", async () => {
            mockedUserRepo.findById.mockResolvedValue(null);
            await expect(service.getById(authUser({userId: "42"}), 42)).rejects.toBe(UserNotFoundError);
        });

        it("should 404 an admin targeting a non-existent/soft-deleted id", async () => {
            mockedUserRepo.findById.mockResolvedValue(null);
            await expect(service.getById(authUser({userId: "1", role: "admin"}), 12345)).rejects.toBe(UserNotFoundError);
        });
    });

    describe("listUsers — cursor keyset (rule 8)", () => {
        it("should return `limit` items, hasMore=true and a nextCursor when the repo yields limit+1 rows", async () => {
            // repo fetches limit+1; here limit=2 → 3 rows, two of which share the same
            // millisecond but differ in MICROSECONDS (`.500123` vs `.500456`) — the exact case
            // a ms-truncated cursor would silently skip. The cursor must carry full precision.
            const rows = [
                listRow(userEntity({id: 30, createdAt: new Date("2026-07-28T12:00:00Z")}), "2026-07-28T12:00:00.000000Z"),
                listRow(userEntity({id: 21, createdAt: new Date("2026-07-28T10:00:00.500Z")}), "2026-07-28T10:00:00.500456Z"),
                listRow(userEntity({id: 20, createdAt: new Date("2026-07-28T10:00:00.500Z")}), "2026-07-28T10:00:00.500123Z"),
            ];
            mockedUserRepo.listUsers.mockResolvedValue(rows);

            const {data, meta} = await service.listUsers(params({limit: 2}));

            expect(data).toHaveLength(2);
            expect(meta.count).toBe(2);
            expect(meta.hasMore).toBe(true);
            // nextCursor encodes the LAST KEPT row (id 21) using its RAW microsecond string,
            // NOT the ms-truncated `entity.createdAt` — so the overflow row id 20 (`.500123`)
            // in the SAME millisecond is not skipped on the next page.
            const decoded = decodeKeysetCursor(meta.nextCursor!);
            expect(decoded).toEqual({createdAt: "2026-07-28T10:00:00.500456Z", id: 21});
            // guard against the ms-truncation regression: the cursor keeps the micros.
            expect(decoded!.createdAt).not.toBe(rows[1].entity.createdAt.toISOString());
        });

        it("should return hasMore=false and nextCursor=null on the last page (rows <= limit)", async () => {
            mockedUserRepo.listUsers.mockResolvedValue([
                listRow(userEntity({id: 30}), "2026-07-28T00:00:00.000000Z"),
                listRow(userEntity({id: 29}), "2026-07-28T00:00:00.000000Z"),
            ]);

            const {data, meta} = await service.listUsers(params({limit: 20}));

            expect(data).toHaveLength(2);
            expect(meta.hasMore).toBe(false);
            expect(meta.nextCursor).toBeNull();
            expect(meta.count).toBe(2);
        });

        it("should forward the parsed params (incl. an opaque cursor) straight to the repository", async () => {
            mockedUserRepo.listUsers.mockResolvedValue([]);
            const p = params({limit: 50, cursor: "opaque-cursor", sortOrder: "asc"});

            await service.listUsers(p);

            expect(mockedUserRepo.listUsers).toHaveBeenCalledWith(p, expect.anything());
        });
    });

    describe("response strips the password hash (rule 10)", () => {
        it("UserResponseDto.from never exposes passwordHash", () => {
            const dto = UserResponseDto.from(userEntity());
            expect(dto).not.toHaveProperty("passwordHash");
            expect(dto).not.toHaveProperty("password_hash");
            expect(JSON.stringify(dto)).not.toContain("argon2id$hash");
        });
    });
});
