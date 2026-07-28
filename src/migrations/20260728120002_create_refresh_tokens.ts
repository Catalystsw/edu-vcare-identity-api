import type {Knex} from "knex";

/**
 * refresh_tokens — rotating refresh-token / session store (owned by the `sessions`
 * module; the migration ships in the auth slice per spec decision #4 because login
 * issues the first row). Only the SHA-256 `token_hash` is stored — the raw token
 * lives solely in the httpOnly cookie. `revoked_at` is set on rotation, logout,
 * reuse detection, or suspension. `device_info` is the truncated User-Agent.
 * `family_id` groups a chain of rotated tokens from one login (one login = one
 * family); reuse detection revokes the whole family (ADR 0002).
 */
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE refresh_tokens (
            id BIGSERIAL PRIMARY KEY,
            public_id UUID NOT NULL DEFAULT gen_random_uuid(),
            user_id BIGINT NOT NULL,
            token_hash VARCHAR(255) NOT NULL,
            family_id UUID NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL,
            revoked_at TIMESTAMPTZ,
            device_info VARCHAR(255),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

            CONSTRAINT fk_refresh_tokens_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            CONSTRAINT uq_refresh_tokens_public_id UNIQUE (public_id)
        );
    `);

    // List / revoke a user's sessions; also covers the fk_refresh_tokens_user_id FK.
    await knex.raw(`CREATE INDEX idx_refresh_tokens_user_id ON refresh_tokens (user_id);`);

    // Validate a presented refresh token on logout / /auth/refresh (lookup by hash).
    await knex.raw(`CREATE INDEX idx_refresh_tokens_token_hash ON refresh_tokens (token_hash);`);

    // Revoke an entire token family on refresh-token reuse detection (ADR 0002): UPDATE ... WHERE family_id = ?.
    await knex.raw(`CREATE INDEX idx_refresh_tokens_family_id ON refresh_tokens (family_id);`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP TABLE IF EXISTS refresh_tokens CASCADE;`);
}
