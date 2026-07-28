import jwt from "jsonwebtoken";
import type {Request, Response, NextFunction} from "express";
import {requireScope} from "../../../src/lib/service-auth/require-scope";
import {requireServiceToken} from "../../../src/lib/service-auth/verify-service-token";
import {issueServiceToken} from "../../../src/lib/service-auth/service-token";
import {InternalScope, SERVICE_SCOPES} from "../../../src/app/internal/enums";
import {ServiceUnauthorizedError, ServiceForbiddenError} from "../../../src/lib/auth/errors";
import {env} from "../../../src/lib/config/env";
import type {AuthService} from "../../../src/lib/types/express";

/**
 * Unit — the `/internal/*` guard chain: `requireServiceToken` (rejects user/absent tokens,
 * rules 1,2) then `requireScope` (enforces the route scope, rule 3 + defensive). No infra.
 */
function reqWith(service?: AuthService, authHeader?: string): Request {
    return {
        service,
        header: (name: string) => (name.toLowerCase() === "authorization" ? authHeader : undefined),
    } as unknown as Request;
}

const res = {} as unknown as Response;

describe("requireScope (spec §4.2, rule 3)", () => {
    it("calls next() with no args when the token carries the required scope", () => {
        const req = reqWith({clientId: "care-service", scope: [...SERVICE_SCOPES]});
        const next = jest.fn() as unknown as NextFunction;

        requireScope(InternalScope.UsersRead)(req, res, next);

        expect(next).toHaveBeenCalledWith();
    });

    it("403 ServiceForbidden — read-only token hitting a write route", () => {
        const req = reqWith({clientId: "care-service", scope: [InternalScope.UsersRead]});
        const next = jest.fn() as unknown as NextFunction;

        requireScope(InternalScope.UsersWrite)(req, res, next);

        expect(next).toHaveBeenCalledWith(ServiceForbiddenError);
    });

    it("403 ServiceForbidden — write-only token hitting a read route", () => {
        const req = reqWith({clientId: "care-service", scope: [InternalScope.UsersWrite]});
        const next = jest.fn() as unknown as NextFunction;

        requireScope(InternalScope.UsersRead)(req, res, next);

        expect(next).toHaveBeenCalledWith(ServiceForbiddenError);
    });

    it("defensive: 401 ServiceUnauthorized (never fail open) when req.service is undefined", () => {
        const req = reqWith(undefined);
        const next = jest.fn() as unknown as NextFunction;

        requireScope(InternalScope.UsersRead)(req, res, next);

        expect(next).toHaveBeenCalledWith(ServiceUnauthorizedError);
    });
});

describe("requireServiceToken — user tokens rejected (rules 1,2)", () => {
    it("401 when there is no Authorization header", () => {
        const req = reqWith(undefined, undefined);
        const next = jest.fn() as unknown as NextFunction;

        requireServiceToken(req, res, next);

        expect(next).toHaveBeenCalledWith(ServiceUnauthorizedError);
    });

    it("401 when a USER token is presented (missing the type:'service' marker) — rule 1", () => {
        // A well-signed token (service key) but with type:'user' must be rejected: a stolen
        // user cookie can never reach the internal surface.
        const userToken = jwt.sign({type: "user", role: "admin"}, env.serviceAuth.privateKey, {
            algorithm: "RS256",
            subject: "42",
            expiresIn: 300,
        });
        const req = reqWith(undefined, `Bearer ${userToken}`);
        const next = jest.fn() as unknown as NextFunction;

        requireServiceToken(req, res, next);

        expect(next).toHaveBeenCalledWith(ServiceUnauthorizedError);
        expect(req.service).toBeUndefined();
    });

    it("401 on a malformed / garbage bearer token — rule 2", () => {
        const req = reqWith(undefined, "Bearer not-a-real-jwt");
        const next = jest.fn() as unknown as NextFunction;

        requireServiceToken(req, res, next);

        expect(next).toHaveBeenCalledWith(ServiceUnauthorizedError);
    });

    it("accepts a valid SERVICE token and sets req.service = {clientId, scope}", () => {
        const {token} = issueServiceToken("care-service", [...SERVICE_SCOPES]);
        const req = reqWith(undefined, `Bearer ${token}`);
        const next = jest.fn() as unknown as NextFunction;

        requireServiceToken(req, res, next);

        expect(next).toHaveBeenCalledWith();
        expect(req.service).toEqual({clientId: "care-service", scope: [...SERVICE_SCOPES]});
    });
});
