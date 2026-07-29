import type {Knex} from "knex";
import jwt from "jsonwebtoken";
import {env} from "../../../src/lib/config/env";
import {SessionService} from "../../../src/app/sessions/service/session.service";
import * as refreshTokenRepository from "../../../src/app/sessions/repository/refresh-token.repository";
import {SessionEntity} from "../../../src/app/sessions/entity/session.entity";
import {UserEntity} from "../../../src/app/auth/entity/user.entity";
import {Role, Status} from "../../../src/app/auth/enums";
import {InvalidTokenError, ForbiddenError} from "../../../src/lib/auth/errors";
import {NotFoundError} from "../../../src/app/sessions/errors";
import type {UserReaderService} from "../../../src/app/auth/service/user-reader.service";
import type {AuthUser} from "../../../src/lib/types/express";
import {hashToken} from "../../../src/pkg/crypto/token";
import {addTime} from "../../../src/pkg/utils/time";

// The repository is a collaborator — the ONLY place it may be mocked is a unit test (§12).
jest.mock("../../../src/app/sessions/repository/refresh-token.repository");

const mockedRepo = refreshTokenRepository as jest.Mocked<typeof refreshTokenRepository>;

/** A persisted refresh-token row (session), live by default. */
function sessionEntity(overrides: Partial<SessionEntity> = {}): SessionEntity {
    return new SessionEntity({
        id: 1,
        publicId: "11111111-2222-3333-4444-555555555555",
        userId: 42,
        tokenHash: hashToken("presented-raw-token"),
        familyId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        expiresAt: addTime(new Date(), "30d"),
        revokedAt: null,
        deviceInfo: "Mozilla/5.0",
        createdAt: new Date("2026-07-28T00:00:00Z"),
        isCurrent: false,
        ...overrides,
    });
}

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

function authUser(overrides: Partial<AuthUser> = {}): AuthUser {
    return {userId: "42", role: "patient", status: "active", ...overrides};
}

describe("SessionService", () => {
    let service: SessionService;
    let userReader: jest.Mocked<Pick<UserReaderService, "findActiveById">>;
    let trx: {commit: jest.Mock; rollback: jest.Mock};
    let conn: Knex;

    beforeEach(() => {
        trx = {commit: jest.fn().mockResolvedValue(undefined), rollback: jest.fn().mockResolvedValue(undefined)};
        conn = {transaction: jest.fn().mockResolvedValue(trx)} as unknown as Knex;
        userReader = {findActiveById: jest.fn()};
        service = new SessionService(userReader as unknown as UserReaderService);
        mockedRepo.insert.mockResolvedValue(undefined);
        mockedRepo.revokeById.mockResolvedValue(1);
        mockedRepo.revokeFamily.mockResolvedValue(2);
        mockedRepo.revokeAllForUser.mockResolvedValue(0);
        mockedRepo.revokeByTokenHash.mockResolvedValue(1);
    });

    describe("rotate — happy path (rule 1)", () => {
        it("should revoke the presented row and insert a child in the SAME family in one transaction", async () => {
            const row = sessionEntity();
            mockedRepo.findByHash.mockResolvedValue(row);
            userReader.findActiveById.mockResolvedValue(userEntity());

            const result = await service.rotate("presented-raw-token", "Mozilla/5.0", conn);

            // presented row revoked inside the trx
            expect(mockedRepo.revokeById).toHaveBeenCalledWith(row.id, trx);
            // child inserted in the SAME family, with a DIFFERENT token hash, inside the trx
            const [inserted, insertConn] = mockedRepo.insert.mock.calls[0];
            expect(insertConn).toBe(trx);
            expect(inserted.family_id).toBe(row.familyId);
            expect(inserted.token_hash).not.toBe(row.tokenHash);
            expect(inserted.user_id).toBe(row.userId);
            expect(inserted.device_info).toBe("Mozilla/5.0");
            // presented row read FOR UPDATE inside the trx so concurrent refreshes serialize
            expect(mockedRepo.findByHash).toHaveBeenCalledWith(hashToken("presented-raw-token"), trx, {
                forUpdate: true,
            });
            // one atomic commit, no rollback
            expect(trx.commit).toHaveBeenCalledTimes(1);
            expect(trx.rollback).not.toHaveBeenCalled();
            // returns a fresh raw token (never the presented one) + user
            expect(result.refresh.rawToken).toBeTruthy();
            expect(hashToken(result.refresh.rawToken)).toBe(inserted.token_hash);
            expect(result.user.id).toBe(42);
        });

        it("should NOT revoke the family on a normal (non-reuse) rotation", async () => {
            mockedRepo.findByHash.mockResolvedValue(sessionEntity());
            userReader.findActiveById.mockResolvedValue(userEntity());

            await service.rotate("presented-raw-token", null, conn);

            expect(mockedRepo.revokeFamily).not.toHaveBeenCalled();
        });
    });

    describe("rotate — fresh access token claims (rule 5)", () => {
        it("should mint an access JWT carrying the user's CURRENT role/status and internal id", async () => {
            mockedRepo.findByHash.mockResolvedValue(sessionEntity({userId: 77}));
            // A pending->active transition must be reflected on refresh (current status).
            userReader.findActiveById.mockResolvedValue(userEntity({id: 77, role: Role.Doctor, status: Status.Active}));

            const result = await service.rotate("presented-raw-token", null, conn);

            const decoded = jwt.verify(result.accessToken, env.jwt.accessPublicKey, {
                algorithms: ["RS256"],
            }) as jwt.JwtPayload;
            expect(decoded.sub).toBe("77");
            expect(decoded.user_id).toBe(77);
            expect(decoded.role).toBe(Role.Doctor);
            expect(decoded.status).toBe(Status.Active);
        });
    });

    describe("rotate — reuse detection (rule 2)", () => {
        // NOTE: reuse detection now runs INSIDE the rotation transaction (the presented row
        // is read FOR UPDATE there), so the family revoke uses `trx` and is persisted by the
        // trx commit — not the auto-committing `conn`. Behaviour is unchanged (family revoked
        // + 401, no child minted); only the connection it runs on changed.
        it("should revoke the ENTIRE family (in the rotation trx) and 401 when the presented token was already revoked", async () => {
            const revoked = sessionEntity({revokedAt: new Date("2026-07-28T01:00:00Z")});
            mockedRepo.findByHash.mockResolvedValue(revoked);

            await expect(service.rotate("presented-raw-token", null, conn)).rejects.toBe(InvalidTokenError);

            expect(mockedRepo.revokeFamily).toHaveBeenCalledWith(revoked.familyId, trx);
            // family revoke is committed, and no new session is minted on a reuse
            expect(trx.commit).toHaveBeenCalledTimes(1);
            expect(trx.rollback).not.toHaveBeenCalled();
            expect(mockedRepo.insert).not.toHaveBeenCalled();
        });

        it("should persist the family revoke (committed in the rotation trx) BEFORE throwing", async () => {
            mockedRepo.findByHash.mockResolvedValue(sessionEntity({revokedAt: new Date()}));

            await service.rotate("presented-raw-token", null, conn).catch(() => undefined);

            // revokeFamily ran inside the trx and the trx was committed, so it persists.
            expect(mockedRepo.revokeFamily.mock.calls[0][1]).toBe(trx);
            expect(trx.commit).toHaveBeenCalledTimes(1);
        });
    });

    describe("rotate — lost rotation race is single-use (rule 1, concurrency)", () => {
        // Two concurrent POST /auth/refresh presenting the SAME still-live token both pass
        // the reuse check, then serialize on the row lock. The loser's revokeById matches 0
        // rows (the row is now revoked). It must NOT insert a second child — that would put
        // two live tokens in one family and bypass reuse detection (breaks ADR 0002).
        it("should treat a 0-row revoke as reuse: revoke the family, 401, and insert NO child", async () => {
            const row = sessionEntity();
            mockedRepo.findByHash.mockResolvedValue(row);
            userReader.findActiveById.mockResolvedValue(userEntity());
            // The presented row was revoked by the concurrent winner between our locked read and the revoke.
            mockedRepo.revokeById.mockResolvedValueOnce(0);

            await expect(service.rotate("presented-raw-token", null, conn)).rejects.toBe(InvalidTokenError);

            // No second live token: the child is NEVER inserted.
            expect(mockedRepo.insert).not.toHaveBeenCalled();
            // The family is revoked (reuse/replay signal) and the revoke is committed.
            expect(mockedRepo.revokeFamily).toHaveBeenCalledWith(row.familyId, trx);
            expect(trx.commit).toHaveBeenCalledTimes(1);
            expect(trx.rollback).not.toHaveBeenCalled();
        });
    });

    describe("rotate — non-enumerating 401 failures (rules 3 & 4)", () => {
        it("should 401 with the family untouched when the token is expired but not revoked (rule 3)", async () => {
            mockedRepo.findByHash.mockResolvedValue(
                sessionEntity({expiresAt: new Date("2000-01-01T00:00:00Z"), revokedAt: null}),
            );

            await expect(service.rotate("presented-raw-token", null, conn)).rejects.toBe(InvalidTokenError);

            expect(mockedRepo.revokeFamily).not.toHaveBeenCalled();
            expect(mockedRepo.insert).not.toHaveBeenCalled();
        });

        it("should 401 and write nothing when the token is unknown (rule 4)", async () => {
            mockedRepo.findByHash.mockResolvedValue(null);

            await expect(service.rotate("ghost-token", null, conn)).rejects.toBe(InvalidTokenError);

            expect(mockedRepo.insert).not.toHaveBeenCalled();
            expect(mockedRepo.revokeFamily).not.toHaveBeenCalled();
            expect(mockedRepo.revokeById).not.toHaveBeenCalled();
        });

        it("should 401 immediately on a blank token without even a hash lookup (rule 4)", async () => {
            await expect(service.rotate("", null, conn)).rejects.toBe(InvalidTokenError);

            expect(mockedRepo.findByHash).not.toHaveBeenCalled();
            expect(mockedRepo.insert).not.toHaveBeenCalled();
        });

        it("should 401 when the account behind a valid token no longer exists", async () => {
            mockedRepo.findByHash.mockResolvedValue(sessionEntity());
            userReader.findActiveById.mockResolvedValue(null);

            await expect(service.rotate("presented-raw-token", null, conn)).rejects.toBe(InvalidTokenError);
            expect(mockedRepo.insert).not.toHaveBeenCalled();
        });

        it("should return the IDENTICAL InvalidToken error for blank, unknown, expired and reused (no enumeration)", async () => {
            const blank = await service.rotate("", null, conn).catch((e) => e);

            mockedRepo.findByHash.mockResolvedValueOnce(null);
            const unknown = await service.rotate("ghost", null, conn).catch((e) => e);

            mockedRepo.findByHash.mockResolvedValueOnce(sessionEntity({expiresAt: new Date("2000-01-01Z")}));
            const expired = await service.rotate("presented-raw-token", null, conn).catch((e) => e);

            mockedRepo.findByHash.mockResolvedValueOnce(sessionEntity({revokedAt: new Date()}));
            const reused = await service.rotate("presented-raw-token", null, conn).catch((e) => e);

            for (const err of [blank, unknown, expired, reused]) {
                expect(err).toBe(InvalidTokenError);
                expect(err.statusCode).toBe(401);
                expect(err.code).toBe("InvalidToken");
            }
        });
    });

    describe("rotate — transaction atomicity (§4.4)", () => {
        it("should roll back and rethrow (persisting no child) when the insert fails inside the trx", async () => {
            mockedRepo.findByHash.mockResolvedValue(sessionEntity());
            userReader.findActiveById.mockResolvedValue(userEntity());
            mockedRepo.insert.mockRejectedValueOnce(new Error("insert failed"));

            await expect(service.rotate("presented-raw-token", null, conn)).rejects.toThrow("insert failed");

            expect(trx.rollback).toHaveBeenCalledTimes(1);
            expect(trx.commit).not.toHaveBeenCalled();
        });
    });

    describe("issue — fresh family per login (rule 6)", () => {
        it("should store a newly-generated UUID v4 family_id, distinct across logins", async () => {
            await service.issue(42, "Mozilla/5.0", conn);
            await service.issue(42, "Mozilla/5.0", conn);

            const firstFamily = mockedRepo.insert.mock.calls[0][0].family_id;
            const secondFamily = mockedRepo.insert.mock.calls[1][0].family_id;

            const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
            expect(firstFamily).toMatch(uuidV4);
            expect(secondFamily).toMatch(uuidV4);
            expect(firstFamily).not.toBe(secondFamily);
            // only the hash is stored, never a raw token
            expect(mockedRepo.insert.mock.calls[0][0]).not.toHaveProperty("token");
        });
    });

    describe("listSessions — ownership (rules 7 & 8)", () => {
        it("should let an owner list their OWN sessions without an existence read", async () => {
            mockedRepo.listActiveForUser.mockResolvedValue([sessionEntity()]);

            const result = await service.listSessions(authUser({userId: "42"}), 42, undefined, conn);

            expect(result).toHaveLength(1);
            expect(userReader.findActiveById).not.toHaveBeenCalled();
        });

        it("should let an admin list ANY user's sessions when the target exists", async () => {
            userReader.findActiveById.mockResolvedValue(userEntity({id: 7}));
            mockedRepo.listActiveForUser.mockResolvedValue([sessionEntity({userId: 7})]);

            const result = await service.listSessions(authUser({userId: "1", role: "admin"}), 7, undefined, conn);

            expect(result).toHaveLength(1);
            expect(userReader.findActiveById).toHaveBeenCalledWith(7, conn);
        });

        it("should 403 when a non-owner, non-admin lists another user's sessions (rule 7)", async () => {
            await expect(
                service.listSessions(authUser({userId: "42", role: "patient"}), 99, undefined, conn),
            ).rejects.toBe(ForbiddenError);

            expect(mockedRepo.listActiveForUser).not.toHaveBeenCalled();
            expect(userReader.findActiveById).not.toHaveBeenCalled();
        });

        it("should 404 when an admin targets a non-existent user (rule 8)", async () => {
            userReader.findActiveById.mockResolvedValue(null);

            await expect(
                service.listSessions(authUser({userId: "1", role: "admin"}), 12345, undefined, conn),
            ).rejects.toBe(NotFoundError);

            expect(mockedRepo.listActiveForUser).not.toHaveBeenCalled();
        });
    });

    describe("current-flag resolution (rule 10)", () => {
        it("should mark exactly the row matching the caller's refresh cookie current, others false", async () => {
            const mine = sessionEntity({id: 1, tokenHash: hashToken("my-raw-token")});
            const other = sessionEntity({id: 2, tokenHash: hashToken("some-other-token")});
            mockedRepo.listActiveForUser.mockResolvedValue([mine, other]);

            const result = await service.listActiveForUser(42, "my-raw-token", conn);

            expect(result.find((s) => s.id === 1)!.isCurrent).toBe(true);
            expect(result.find((s) => s.id === 2)!.isCurrent).toBe(false);
        });

        it("should mark ALL sessions non-current when an admin views another user (no cookie match)", async () => {
            mockedRepo.listActiveForUser.mockResolvedValue([
                sessionEntity({id: 1, tokenHash: hashToken("target-a")}),
                sessionEntity({id: 2, tokenHash: hashToken("target-b")}),
            ]);

            const result = await service.listActiveForUser(7, "admins-own-token", conn);

            expect(result.every((s) => s.isCurrent === false)).toBe(true);
        });

        it("should mark ALL sessions non-current when no refresh cookie is presented", async () => {
            mockedRepo.listActiveForUser.mockResolvedValue([sessionEntity({tokenHash: hashToken("x")})]);

            const result = await service.listActiveForUser(42, undefined, conn);

            expect(result.every((s) => s.isCurrent === false)).toBe(true);
        });
    });

    describe("revokeSessions & revokeAllForUser (rule 9)", () => {
        it("should authorize then revoke every active row for an owner, returning the count", async () => {
            mockedRepo.revokeAllForUser.mockResolvedValue(3);

            const count = await service.revokeSessions(authUser({userId: "42"}), 42, conn);

            expect(count).toBe(3);
            // The revoke runs inside a per-user advisory-lock transaction (not the raw conn) so
            // it serializes with concurrent rotations — the lock is taken FIRST, on the trx.
            expect(mockedRepo.acquireUserLock).toHaveBeenCalledWith(42, trx);
            expect(mockedRepo.revokeAllForUser).toHaveBeenCalledWith(42, trx);
            expect(trx.commit).toHaveBeenCalledTimes(1);
        });

        it("should be idempotent — a second revoke returns 0 and still succeeds", async () => {
            mockedRepo.revokeAllForUser.mockResolvedValueOnce(3).mockResolvedValueOnce(0);

            await service.revokeAllForUser(42, conn);
            const second = await service.revokeAllForUser(42, conn);

            expect(second).toBe(0);
        });

        it("should 403 before revoking when a non-owner non-admin calls revokeSessions", async () => {
            await expect(service.revokeSessions(authUser({userId: "42"}), 99, conn)).rejects.toBe(ForbiddenError);
            expect(mockedRepo.revokeAllForUser).not.toHaveBeenCalled();
        });

        it("should 404 when an admin revokes sessions for a non-existent user", async () => {
            userReader.findActiveById.mockResolvedValue(null);
            await expect(
                service.revokeSessions(authUser({userId: "1", role: "admin"}), 12345, conn),
            ).rejects.toBe(NotFoundError);
            expect(mockedRepo.revokeAllForUser).not.toHaveBeenCalled();
        });
    });

    describe("per-user advisory lock serializes bulk-revoke with rotate (rule 5 / ADR 0002)", () => {
        it("rotate takes pg_advisory_xact_lock(userId) on the trx BEFORE minting the child token", async () => {
            const row = sessionEntity({userId: 77});
            mockedRepo.findByHash.mockResolvedValue(row);
            userReader.findActiveById.mockResolvedValue(userEntity({id: 77}));

            await service.rotate("presented-raw-token", null, conn);

            // The lock is taken on the rotation trx, keyed by the token's user, before the insert.
            expect(mockedRepo.acquireUserLock).toHaveBeenCalledWith(77, trx);
            const lockOrder = mockedRepo.acquireUserLock.mock.invocationCallOrder[0];
            const insertOrder = mockedRepo.insert.mock.invocationCallOrder[0];
            expect(lockOrder).toBeLessThan(insertOrder);
        });

        it("revokeAllForUser takes the lock then bulk-revokes, both on the same trx", async () => {
            mockedRepo.revokeAllForUser.mockResolvedValue(2);

            await service.revokeAllForUser(42, conn);

            expect(mockedRepo.acquireUserLock).toHaveBeenCalledWith(42, trx);
            expect(mockedRepo.revokeAllForUser).toHaveBeenCalledWith(42, trx);
            const lockOrder = mockedRepo.acquireUserLock.mock.invocationCallOrder[0];
            const revokeOrder = mockedRepo.revokeAllForUser.mock.invocationCallOrder[0];
            expect(lockOrder).toBeLessThan(revokeOrder);
        });

        it("revokeAllExcept takes the lock then bulk-revokes (keeping the caller's session), on the trx", async () => {
            mockedRepo.revokeAllExcept.mockResolvedValue(1);

            await service.revokeAllExcept(42, "keep-this-raw-token", conn);

            expect(mockedRepo.acquireUserLock).toHaveBeenCalledWith(42, trx);
            expect(mockedRepo.revokeAllExcept).toHaveBeenCalledWith(42, hashToken("keep-this-raw-token"), trx);
            const lockOrder = mockedRepo.acquireUserLock.mock.invocationCallOrder[0];
            const revokeOrder = mockedRepo.revokeAllExcept.mock.invocationCallOrder[0];
            expect(lockOrder).toBeLessThan(revokeOrder);
        });
    });

    describe("revokeCurrent — unchanged (rule 11)", () => {
        it("should revoke exactly the presented session's refresh token by its hash", async () => {
            await service.revokeCurrent("raw-refresh-token", conn);
            expect(mockedRepo.revokeByTokenHash).toHaveBeenCalledWith(hashToken("raw-refresh-token"), conn);
        });

        it("should be a no-op on a blank token without touching the repository", async () => {
            await expect(service.revokeCurrent("", conn)).resolves.toBeUndefined();
            expect(mockedRepo.revokeByTokenHash).not.toHaveBeenCalled();
        });
    });
});
