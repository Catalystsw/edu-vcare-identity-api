import jwt from "jsonwebtoken";
import {env} from "../config/env";
import {toMs} from "../../pkg/utils/time";

/** Marker claim distinguishing a service token from a user token. */
const SERVICE_TOKEN_TYPE = "service";

export interface ServiceTokenClaims {
    sub: string; // client_id of the calling service
    type: typeof SERVICE_TOKEN_TYPE;
    scope: string[];
}

/**
 * Issue a short-lived, scoped RS256 service token (§14). Signed with the
 * SERVICE key (separate from the user access key), so a leaked user key can
 * never mint a service token and vice-versa.
 */
export function issueServiceToken(clientId: string, scope: string[]): {token: string; expiresIn: number} {
    const expiresInSec = Math.floor(toMs(env.serviceAuth.tokenTtl) / 1000);
    const token = jwt.sign({type: SERVICE_TOKEN_TYPE, scope}, env.serviceAuth.privateKey, {
        algorithm: "RS256",
        subject: clientId,
        expiresIn: expiresInSec,
    });
    return {token, expiresIn: expiresInSec};
}

/**
 * Verify a service token. Throws if invalid/expired or if the token is not a
 * service token (a user token presented to /internal/* must be rejected).
 */
export function verifyServiceToken(token: string): ServiceTokenClaims {
    const payload = jwt.verify(token, env.serviceAuth.publicKey, {
        algorithms: ["RS256"],
    }) as jwt.JwtPayload;

    if (payload.type !== SERVICE_TOKEN_TYPE) {
        throw new Error("Not a service token");
    }
    return {
        sub: String(payload.sub ?? ""),
        type: SERVICE_TOKEN_TYPE,
        scope: Array.isArray(payload.scope) ? payload.scope.map(String) : [],
    };
}
