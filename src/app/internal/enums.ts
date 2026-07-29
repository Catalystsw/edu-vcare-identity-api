/**
 * Service-token scopes for the `/internal/*` surface (spec §5). Values are the stable
 * scope strings carried in the issued service token's `scope` claim and checked by
 * `requireScope`. The exchange grants BOTH scopes; each route requires exactly the one
 * it needs (read vs write), deny-by-default (§14).
 */
export enum InternalScope {
    UsersRead = "internal.users:read",
    UsersWrite = "internal.users:write",
}

/** The full set of scopes minted by the client-credentials exchange (spec §4.1). */
export const SERVICE_SCOPES: string[] = [InternalScope.UsersRead, InternalScope.UsersWrite];
