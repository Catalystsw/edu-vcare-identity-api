import {randomBytes, createHash} from "crypto";

/**
 * Framework-free token primitives (pkg — no app/lib imports, no env, no
 * singletons). Used to mint opaque single-use secrets (email-verification,
 * refresh tokens) and to hash them at rest — the raw secret lives only in the
 * cookie / email link; only the SHA-256 hash is ever stored.
 */

/** Cryptographically-random opaque token, hex-encoded (default 32 bytes → 64 hex chars). */
export function generateToken(bytes = 32): string {
    return randomBytes(bytes).toString("hex");
}

/** SHA-256 hex digest of a raw token — the at-rest form stored in the DB. */
export function hashToken(raw: string): string {
    return createHash("sha256").update(raw).digest("hex");
}
