/**
 * Input to `signAccessToken` (§3.6). Lives in lib/auth so the minting helper stays
 * app-agnostic (lib may not import app/<module>/*). `userId` is the internal
 * bigint id; it becomes both `sub` and `user_id` in the token.
 */
export interface AccessTokenClaims {
    userId: number;
    role: string;
    status: string;
}
