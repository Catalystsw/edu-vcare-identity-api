import {injectable} from "tsyringe";
import argon2 from "argon2";
import {env} from "../../../lib/config/env";

/**
 * PasswordService — the single owner of password hashing/verification across Identity
 * (§13.1 / ADR 0001). Extracted from `AuthService` so `auth` (register/login) and
 * `password-management` (reset/change) share ONE argon2id implementation over the
 * `ARGON2_*` env parameters rather than re-implementing it. A leaf seam: it depends only
 * on `env`, so no module that injects it introduces a DI cycle. Plaintext passwords and
 * hashes are NEVER logged here.
 */
@injectable()
export class PasswordService {
    /** argon2id options sourced from env (§7). */
    private options(): argon2.Options {
        return {
            type: argon2.argon2id,
            memoryCost: env.argon2.memoryKib,
            timeCost: env.argon2.timeCost,
            parallelism: env.argon2.parallelism,
        };
    }

    /** Hash a plaintext password with argon2id → an `$argon2id$…` encoded string. */
    async hash(plain: string): Promise<string> {
        return argon2.hash(plain, this.options());
    }

    /**
     * Verify a plaintext password against a stored argon2 hash. A malformed/foreign hash
     * (verify throws) is treated as a non-match rather than an error, so callers get a
     * plain boolean and the timing/behaviour stays uniform (no enumeration).
     */
    async verify(hash: string, plain: string): Promise<boolean> {
        return argon2.verify(hash, plain).catch(() => false);
    }
}
