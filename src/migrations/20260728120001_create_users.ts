import type {Knex} from "knex";

/**
 * users — the account of record (owned by the `auth` module). Internal bigint PK
 * (never exposed; carried in the JWT `sub`/`user_id`), external `public_id` UUID.
 * `role`/`status` are enum-like VARCHAR CHECKs mirroring app/auth/enums.ts and are
 * carried in the access token so Care authorizes locally. Soft-delete via
 * `deleted_at`; email is unique only among LIVE rows (partial unique index), so a
 * soft-deleted account never blocks re-registration. No updated_at trigger — the
 * service sets `updated_at = NOW()` on every write (§4/§8).
 * pgcrypto (gen_random_uuid) is enabled by 20260723000000_enable_extensions.
 */
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE users (
            id BIGSERIAL PRIMARY KEY,
            public_id UUID NOT NULL DEFAULT gen_random_uuid(),
            email VARCHAR(255) NOT NULL,
            phone VARCHAR(32),
            password_hash VARCHAR(255) NOT NULL,
            full_name VARCHAR(255) NOT NULL,
            avatar_url TEXT,
            role VARCHAR(20) NOT NULL CONSTRAINT chk_users_role CHECK (role IN ('patient','doctor','admin')),
            status VARCHAR(20) NOT NULL CONSTRAINT chk_users_status CHECK (status IN ('pending','active','suspended','rejected')),
            email_verified_at TIMESTAMPTZ,
            timezone VARCHAR(64) NOT NULL,
            locale VARCHAR(16) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            deleted_at TIMESTAMPTZ,

            CONSTRAINT uq_users_public_id UNIQUE (public_id)
        );
    `);

    // Public-id lookups for /users/:id and cross-service hydration (later modules) are
    // served by the btree that uq_users_public_id UNIQUE (public_id) already creates —
    // no separate index needed.

    // One live account per email; drives findByEmail (login) and the register
    // uniqueness pre-check. Partial so a soft-deleted row does not block re-registration.
    await knex.raw(`CREATE UNIQUE INDEX uq_users_email ON users (email) WHERE deleted_at IS NULL;`);

    // Serves the admin keyset list GET /users (user.repository.listUsers):
    //   WHERE deleted_at IS NULL ORDER BY created_at DESC, id DESC  (with a (created_at,id)
    //   keyset predicate). The (created_at, id) order matches the sort + tiebreak so each
    //   page is an index range scan, not a full scan + sort. Partial to mirror the query's
    //   deleted_at IS NULL filter (soft-deleted rows are never listed).
    await knex.raw(`CREATE INDEX idx_users_created_at_id ON users (created_at, id) WHERE deleted_at IS NULL;`);

    // Admin status filtering (later /users admin list module).
    await knex.raw(`CREATE INDEX idx_users_status ON users (status);`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP TABLE IF EXISTS users CASCADE;`);
}
