import type {Knex} from "knex";

/**
 * password_resets — single-use password-reset tokens (owned by the
 * `password-management` module). Only the SHA-256 hash of the secret is stored
 * (`token`); the raw token travels solely in the emailed reset link and is never
 * persisted in the clear. `used_at` is stamped when the token is consumed so it
 * cannot be reused; `NULL` ⇒ still outstanding. Mirrors `email_verifications`.
 */
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE password_resets (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL,
            token VARCHAR(255) NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL,
            used_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

            CONSTRAINT fk_password_resets_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    `);

    // Invalidate a user's outstanding resets (forgot-password) + cover the fk_password_resets_user_id FK.
    await knex.raw(`CREATE INDEX idx_password_resets_user_id ON password_resets (user_id);`);

    // Look up a reset by token hash (reset-password path).
    await knex.raw(`CREATE INDEX idx_password_resets_token ON password_resets (token);`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP TABLE IF EXISTS password_resets CASCADE;`);
}
