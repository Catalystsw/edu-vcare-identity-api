import {injectable} from "tsyringe";
import {env} from "../../../lib/config/env";
import {issueServiceToken} from "../../../lib/service-auth/service-token";
import {timingSafeEqualStr} from "../../../pkg/crypto/constant-time";
import {SERVICE_SCOPES} from "../enums";
import {InvalidServiceCredentialsError} from "../errors";
import type {ServiceTokenRequestDto} from "../dto/service-token-request.dto";
import type {ServiceTokenResult} from "../types";

/**
 * ServiceTokenService — the client-credentials exchange (spec §4.1). It authenticates the
 * CALLING SERVICE (never an end-user) by constant-time-comparing the presented
 * `client_id`/`client_secret` against `env.serviceAuth.*`, then mints a short-lived scoped
 * RS256 service token via `issueServiceToken`. No token is persisted (stateless RS256);
 * the secret and the issued token are NEVER logged (§8/§14).
 */
@injectable()
export class ServiceTokenService {
    exchange(dto: ServiceTokenRequestDto): ServiceTokenResult {
        // Evaluate BOTH comparisons unconditionally (no short-circuit) so the exchange
        // leaks no signal about which field was wrong (§4.1/§7).
        const idOk = timingSafeEqualStr(dto.client_id, env.serviceAuth.clientId);
        const secretOk = timingSafeEqualStr(dto.client_secret, env.serviceAuth.clientSecret);
        if (!idOk || !secretOk) {
            // Generic 401 — no field enumeration.
            throw InvalidServiceCredentialsError;
        }

        const {token, expiresIn} = issueServiceToken(dto.client_id, [...SERVICE_SCOPES]);
        return {token, expiresIn, scope: SERVICE_SCOPES.join(" ")};
    }
}
