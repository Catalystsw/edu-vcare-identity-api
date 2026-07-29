/** snake_case row inserted into `email_verifications` (only the hashed token is stored). */
export interface NewEmailVerificationRow {
    user_id: number;
    token: string;
    expires_at: Date;
}

/** Raw `email_verifications` row shape returned by the query builder (repository-internal, §6). */
export interface EmailVerificationRow {
    id: string | number;
    user_id: string | number;
    token: string;
    expires_at: Date;
    verified_at: Date | null;
    created_at: Date;
}
