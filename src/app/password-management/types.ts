/** snake_case row inserted into `password_resets` (only the hashed token is stored). */
export interface NewPasswordResetRow {
    user_id: number;
    token: string;
    expires_at: Date;
}

/** Raw `password_resets` row shape returned by the query builder (repository-internal, §6). */
export interface PasswordResetRow {
    id: string | number;
    user_id: string | number;
    token: string;
    expires_at: Date;
    used_at: Date | null;
    created_at: Date;
}
