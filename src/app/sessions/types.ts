import type {UserEntity} from "../auth/entity/user.entity";
import type {IssuedSession} from "../auth/types";

/** snake_case row inserted into `refresh_tokens` (only the hashed token is stored). */
export interface NewRefreshTokenRow {
    user_id: number;
    token_hash: string;
    family_id: string;
    expires_at: Date;
    device_info: string | null;
}

/**
 * Options for the presented-row read during rotation. `forUpdate` takes a `SELECT … FOR
 * UPDATE` row lock so two concurrent refreshes of the SAME token serialize on the row
 * (the loser re-reads it already-revoked and takes the reuse path) — see §4.1 rotation.
 */
export interface RefreshTokenLookupOptions {
    forUpdate?: boolean;
}

/** Raw `refresh_tokens` row shape returned by the query builder (repository-internal). */
export interface RefreshTokenRow {
    id: string | number;
    public_id: string;
    user_id: string | number;
    token_hash: string;
    family_id: string;
    expires_at: Date;
    revoked_at: Date | null;
    device_info: string | null;
    created_at: Date;
}

/**
 * Result of a successful `rotate` — the freshly-minted access JWT, the new refresh
 * session (raw token + expiry, for the cookie), and the user whose current
 * `role`/`status` were baked into the access token. The controller sets both cookies.
 */
export interface RotateResult {
    accessToken: string;
    refresh: IssuedSession;
    user: UserEntity;
}
