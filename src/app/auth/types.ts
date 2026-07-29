import type {UserEntity} from "./entity/user.entity";
import type {Role, Status} from "./enums";

/** Optional read modifiers for a `users` lookup. `forUpdate` takes a row lock (`SELECT … FOR UPDATE`). */
export interface UserLookupOptions {
    forUpdate?: boolean;
}

/** Return shape of the issuance seams (§1). Both are structurally `{rawToken, expiresAt}`. */
export interface IssuedToken {
    rawToken: string;
    expiresAt: Date;
}

export interface IssuedSession {
    rawToken: string;
    expiresAt: Date;
}

/** Decoded access-token claim set (§3.6). `sub` and `user_id` both carry the internal id. */
export interface JwtClaims {
    sub: string;
    user_id: number;
    role: Role;
    status: Status;
    iat: number;
    exp: number;
}

/** camelCase self-update patch handed from the controller to the service (PATCH /auth/me). */
export interface UpdateUserPatch {
    fullName?: string;
    phone?: string | null;
    avatarUrl?: string | null;
    timezone?: string;
    locale?: string;
}

/** snake_case row the repository inserts into `users` (register writes status=pending). */
export interface NewUserRow {
    email: string;
    phone: string | null;
    password_hash: string;
    full_name: string;
    role: string;
    status: string;
    timezone: string;
    locale: string;
}

/** snake_case partial row the repository writes on update (service adds updated_at). */
export interface UpdateUserRow {
    full_name?: string;
    phone?: string | null;
    avatar_url?: string | null;
    timezone?: string;
    locale?: string;
}

/** Raw `users` row shape returned by the query builder (repository-internal). */
export interface UserRow {
    id: string | number;
    public_id: string;
    email: string;
    phone: string | null;
    password_hash: string;
    full_name: string;
    avatar_url: string | null;
    role: string;
    status: string;
    email_verified_at: Date | null;
    timezone: string;
    locale: string;
    created_at: Date;
    updated_at: Date;
    deleted_at: Date | null;
}

/** Result of a successful login — the user plus the minted access token and first refresh session. */
export interface LoginResult {
    user: UserEntity;
    accessToken: string;
    refresh: IssuedSession;
}

/**
 * One row of the admin keyset list (`listUsers`). Pairs the mapped `UserEntity` with the
 * RAW, full-precision (microsecond) `created_at` string selected alongside it, so the
 * service can encode a keyset cursor that round-trips the exact instant. The entity's
 * `createdAt` is a JS `Date` (millisecond-precise only) and must NOT be used for the
 * cursor — see `lib/http/pagination/keyset-cursor.ts`.
 */
export interface ListUsersRow {
    entity: UserEntity;
    createdAtCursor: string;
}
