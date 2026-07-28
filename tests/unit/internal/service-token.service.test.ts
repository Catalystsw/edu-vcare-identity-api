import crypto from "crypto";
import {ServiceTokenService} from "../../../src/app/internal/service/service-token.service";
import {InvalidServiceCredentialsError} from "../../../src/app/internal/errors";
import {SERVICE_SCOPES, InternalScope} from "../../../src/app/internal/enums";
import {verifyServiceToken} from "../../../src/lib/service-auth/service-token";
import {env} from "../../../src/lib/config/env";
import {logger} from "../../../src/lib/logger/logger";
import type {ServiceTokenRequestDto} from "../../../src/app/internal/dto/service-token-request.dto";

/**
 * Unit — ServiceTokenService.exchange (spec §4.1 / rules 4,5,6,13). A pure unit: its only
 * collaborators are `crypto`, `env`, and `issueServiceToken` (real RS256 keys are loaded
 * from .env.test, so the issued token is decodable via `verifyServiceToken`). No DB/Redis.
 */
function dto(overrides: Partial<ServiceTokenRequestDto> = {}): ServiceTokenRequestDto {
    return {
        grant_type: "client_credentials",
        client_id: env.serviceAuth.clientId,
        client_secret: env.serviceAuth.clientSecret,
        ...overrides,
    };
}

describe("ServiceTokenService.exchange", () => {
    const service = new ServiceTokenService();

    describe("valid credentials mint a scoped service token (rule 4)", () => {
        it("issues a token carrying BOTH scopes, type=service, sub=client_id, TTL in seconds", () => {
            const result = service.exchange(dto());

            // scope string is the space-delimited granted scopes
            expect(result.scope).toBe(`${InternalScope.UsersRead} ${InternalScope.UsersWrite}`);
            // expires_in equals the configured TTL in whole seconds (SERVICE_TOKEN_TTL=300s)
            expect(result.expiresIn).toBe(300);

            // the ISSUED token decodes to exactly both scopes, service marker, and client_id
            const claims = verifyServiceToken(result.token);
            expect(claims.type).toBe("service");
            expect(claims.sub).toBe(env.serviceAuth.clientId);
            expect(claims.scope).toEqual([InternalScope.UsersRead, InternalScope.UsersWrite]);
            expect(claims.scope).toEqual(SERVICE_SCOPES);
        });
    });

    describe("invalid credentials → generic 401, no token (rule 5)", () => {
        it("rejects a wrong client_id", () => {
            expect(() => service.exchange(dto({client_id: "wrong-service"}))).toThrow(InvalidServiceCredentialsError);
        });

        it("rejects a wrong client_secret", () => {
            expect(() => service.exchange(dto({client_secret: "totally-wrong-secret-value"}))).toThrow(
                InvalidServiceCredentialsError,
            );
        });

        it("rejects when BOTH are wrong with the SAME generic error (no field enumeration)", () => {
            let idErr: unknown;
            let bothErr: unknown;
            try {
                service.exchange(dto({client_id: "x"}));
            } catch (e) {
                idErr = e;
            }
            try {
                service.exchange(dto({client_id: "x", client_secret: "y"}));
            } catch (e) {
                bothErr = e;
            }
            // identical error instance/wording regardless of which field is wrong
            expect(idErr).toBe(InvalidServiceCredentialsError);
            expect(bothErr).toBe(InvalidServiceCredentialsError);
            expect((idErr as Error).message).toBe((bothErr as Error).message);
            expect(InvalidServiceCredentialsError.statusCode).toBe(401);
        });
    });

    describe("constant-time compare is length-guarded (rule 6)", () => {
        it("a different-length secret yields a clean 401 (never a timingSafeEqual length throw)", () => {
            // A shorter secret would make crypto.timingSafeEqual throw 'input length' if passed
            // directly; the length guard must convert it to a clean InvalidServiceCredentials.
            expect(() => service.exchange(dto({client_secret: "x"}))).toThrow(InvalidServiceCredentialsError);
        });

        it("uses crypto.timingSafeEqual for the constant-time comparison", () => {
            const spy = jest.spyOn(crypto, "timingSafeEqual");
            service.exchange(dto());
            // both id and secret compared in constant time (equal-length path)
            expect(spy).toHaveBeenCalled();
            spy.mockRestore();
        });
    });

    describe("the secret and token are never logged (rule 13)", () => {
        it("emits no log line containing the client_secret or the issued token", () => {
            const spies = [
                jest.spyOn(logger, "info").mockImplementation(() => {}),
                jest.spyOn(logger, "warn").mockImplementation(() => {}),
                jest.spyOn(logger, "error").mockImplementation(() => {}),
                jest.spyOn(logger, "debug").mockImplementation(() => {}),
            ];

            const result = service.exchange(dto());

            for (const spy of spies) {
                for (const call of spy.mock.calls) {
                    const serialized = JSON.stringify(call);
                    expect(serialized).not.toContain(env.serviceAuth.clientSecret);
                    expect(serialized).not.toContain(result.token);
                }
                spy.mockRestore();
            }
        });
    });
});
