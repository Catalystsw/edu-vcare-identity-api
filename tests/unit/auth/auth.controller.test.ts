import type {Request, Response, NextFunction} from "express";
import {AuthController} from "../../../src/app/auth/controller/auth.controller";
import {AppError} from "../../../src/lib/error/AppError";
import {ACCESS_COOKIE} from "../../../src/lib/auth/authenticate";
import {REFRESH_COOKIE} from "../../../src/app/sessions/cookies";
import {UserEntity} from "../../../src/app/auth/entity/user.entity";
import {Role, Status} from "../../../src/app/auth/enums";
import type {AuthService} from "../../../src/app/auth/service/auth.service";

function userEntity(overrides: Partial<UserEntity> = {}): UserEntity {
    return new UserEntity({
        id: 1,
        publicId: "pub-1",
        email: "u@example.com",
        phone: null,
        passwordHash: "argon2id$SECRET-HASH",
        fullName: "U",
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

type MockRes = Response & {
    _status: number;
    _json: unknown;
    cookie: jest.Mock;
    clearCookie: jest.Mock;
};

function mockRes(): MockRes {
    const res = {
        _status: 0,
        _json: undefined as unknown,
        cookie: jest.fn(),
        clearCookie: jest.fn(),
        status(code: number) {
            this._status = code;
            return this;
        },
        json(body: unknown) {
            this._json = body;
            return this;
        },
    };
    return res as unknown as MockRes;
}

function mockReq(over: Record<string, unknown> = {}): Request {
    return {
        body: {},
        cookies: {},
        user: {userId: "1", role: "patient", status: "active"},
        get: () => undefined,
        ...over,
    } as unknown as Request;
}

describe("AuthController", () => {
    let service: jest.Mocked<Pick<AuthService, "register" | "login" | "logout" | "getMe" | "updateMe">>;
    let controller: AuthController;
    let next: NextFunction;

    beforeEach(() => {
        service = {
            register: jest.fn(),
            login: jest.fn(),
            logout: jest.fn(),
            getMe: jest.fn(),
            updateMe: jest.fn(),
        };
        controller = new AuthController(service as unknown as AuthService);
        next = jest.fn();
    });

    describe("updateMe", () => {
        it("should reject an empty patch body with 400 ValidationError and not call the service", async () => {
            const res = mockRes();
            await controller.updateMe(mockReq({body: {}}), res, next);

            expect(service.updateMe).not.toHaveBeenCalled();
            expect(next).toHaveBeenCalledTimes(1);
            const err = (next as jest.Mock).mock.calls[0][0] as AppError;
            expect(err).toBeInstanceOf(AppError);
            expect(err.statusCode).toBe(400);
            expect(err.code).toBe("ValidationError");
        });

        it("should pass a valid patch through with the caller's own id and return 200 without the hash", async () => {
            service.updateMe.mockResolvedValue(userEntity({fullName: "Renamed"}));
            const res = mockRes();

            await controller.updateMe(mockReq({body: {fullName: "Renamed"}}), res, next);

            expect(service.updateMe).toHaveBeenCalledWith(1, expect.objectContaining({fullName: "Renamed"}));
            expect(res._status).toBe(200);
            expect(JSON.stringify(res._json)).not.toContain("SECRET-HASH");
            expect(next).not.toHaveBeenCalled();
        });
    });

    describe("getMe", () => {
        it("should resolve the subject from the verified req.user, never the client body (rule 9)", async () => {
            service.getMe.mockResolvedValue(userEntity({id: 1}));
            const res = mockRes();

            await controller.getMe(mockReq({user: {userId: "1", role: "patient", status: "active"}}), res, next);

            expect(service.getMe).toHaveBeenCalledWith(1);
            expect(res._status).toBe(200);
        });
    });

    describe("login", () => {
        it("should set both auth cookies and return 200 with a hash-free profile", async () => {
            service.login.mockResolvedValue({
                user: userEntity(),
                accessToken: "access-jwt",
                refresh: {rawToken: "refresh-raw", expiresAt: new Date()},
            });
            const res = mockRes();

            await controller.login(mockReq({body: {email: "u@example.com", password: "supersecret"}}), res, next);

            const cookieNames = res.cookie.mock.calls.map((c) => c[0]);
            expect(cookieNames).toContain(ACCESS_COOKIE);
            expect(cookieNames).toContain(REFRESH_COOKIE);
            expect(res._status).toBe(200);
            expect(JSON.stringify(res._json)).not.toContain("SECRET-HASH");
        });

        it("should derive device info from the User-Agent header, truncated to 255 chars (rule 7)", async () => {
            service.login.mockResolvedValue({
                user: userEntity(),
                accessToken: "access-jwt",
                refresh: {rawToken: "refresh-raw", expiresAt: new Date()},
            });
            const longUa = "A".repeat(300);
            const req = mockReq({body: {email: "u@example.com", password: "supersecret"}, get: () => longUa});

            await controller.login(req, mockRes(), next);

            const deviceInfo = service.login.mock.calls[0][1];
            expect(deviceInfo).toHaveLength(255);
        });
    });

    describe("logout", () => {
        it("should revoke the current refresh cookie and clear both auth cookies (rule 8)", async () => {
            service.logout.mockResolvedValue(undefined);
            const res = mockRes();
            const req = mockReq({cookies: {[REFRESH_COOKIE]: "refresh-raw"}});

            await controller.logout(req, res, next);

            expect(service.logout).toHaveBeenCalledWith("refresh-raw");
            const cleared = res.clearCookie.mock.calls.map((c) => c[0]);
            expect(cleared).toContain(ACCESS_COOKIE);
            expect(cleared).toContain(REFRESH_COOKIE);
            expect(res._status).toBe(200);
            expect(res._json).toEqual({success: true, data: {message: "ok"}});
        });

        it("should still succeed and clear cookies when no refresh cookie is present (idempotent, rule 8)", async () => {
            service.logout.mockResolvedValue(undefined);
            const res = mockRes();

            await controller.logout(mockReq({cookies: {}}), res, next);

            expect(service.logout).toHaveBeenCalledWith("");
            expect(res._status).toBe(200);
        });
    });
});
