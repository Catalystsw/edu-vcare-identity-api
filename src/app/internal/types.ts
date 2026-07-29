/**
 * Module type aliases (§6 — no inline types in service/controller/dto files).
 */

/** The result of a successful service-token exchange (`ServiceTokenService.exchange`). */
export interface ServiceTokenResult {
    /** The signed short-lived RS256 service JWT. Never logged (§8/§14). */
    token: string;
    /** Token lifetime in whole seconds (from `SERVICE_TOKEN_TTL`). */
    expiresIn: number;
    /** Space-delimited granted scopes, e.g. `"internal.users:read internal.users:write"`. */
    scope: string;
}
