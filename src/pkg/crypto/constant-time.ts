import {timingSafeEqual} from "crypto";

/**
 * Constant-time string compare (framework-free pkg primitive — no app/lib imports, no
 * env, no singletons). `crypto.timingSafeEqual` THROWS on unequal-length buffers, which
 * would itself leak length via an exception — so we guard the length first and return
 * `false`, keeping the caller on a single clean failure path. The comparison itself is
 * timing-safe; the length guard only reveals whether the lengths match, which for a
 * fixed-length configured secret discloses nothing about its value.
 */
export function timingSafeEqualStr(a: string, b: string): boolean {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) {
        return false;
    }
    return timingSafeEqual(bufA, bufB);
}
