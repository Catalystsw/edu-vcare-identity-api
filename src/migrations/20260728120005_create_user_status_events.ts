import type {Knex} from "knex";

/**
 * user_status_events — append-only audit trail of account-status transitions
 * (owned by the `users` module; ADR 0004). One row is inserted inside the same
 * transaction as the `users.status` flip (and, on `→suspended`, the revoke-all),
 * so the audit can never silently disagree with `users.status`. No `public_id`
 * (rows are never externally addressed) and no soft-delete (append-only).
 * `actor`/`source` are resolved server-side, never from client input.
 */
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE user_status_events (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL,
            from_status VARCHAR(20) NOT NULL CONSTRAINT chk_user_status_events_from_status CHECK (from_status IN ('pending','active','suspended','rejected')),
            to_status VARCHAR(20) NOT NULL CONSTRAINT chk_user_status_events_to_status CHECK (to_status IN ('pending','active','suspended','rejected')),
            reason VARCHAR(500),
            actor VARCHAR(255) NOT NULL,
            source VARCHAR(20) NOT NULL CONSTRAINT chk_user_status_events_source CHECK (source IN ('public','internal')),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

            CONSTRAINT fk_user_status_events_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    `);

    // A single user's transition history, newest first (equality on user_id, range/sort on created_at).
    // Also covers the fk_user_status_events_user_id FK (Postgres does not auto-index FKs, §7).
    await knex.raw(`CREATE INDEX idx_user_status_events_user_id ON user_status_events (user_id, created_at);`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP TABLE IF EXISTS user_status_events CASCADE;`);
}
