import type {Knex} from "knex";

/**
 * email_verifications — single-use email-verification tokens (owned by the
 * `email-verification` module; the migration ships in the auth slice per spec
 * decision #4 because register issues the first row). Only the SHA-256 hash of
 * the secret is stored (`token`); `verified_at` is set by module 3 when consumed.
 */
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE email_verifications (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL,
            token VARCHAR(255) NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL,
            verified_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

            CONSTRAINT fk_email_verifications_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    `);

    // Find a user's outstanding verification; also covers the fk_email_verifications_user_id FK.
    await knex.raw(`CREATE INDEX idx_email_verifications_user_id ON email_verifications (user_id);`);

    // Look up a verification by token hash (module 3 verify path).
    await knex.raw(`CREATE INDEX idx_email_verifications_token ON email_verifications (token);`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP TABLE IF EXISTS email_verifications CASCADE;`);
}
