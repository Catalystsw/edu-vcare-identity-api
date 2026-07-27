/**
 * Framework-free time helpers (pkg — no app/lib imports, no env, no singletons).
 * Centralizes duration math so nothing inlines `Date.now() + n * 1000` (§8).
 */

const UNIT_MS: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
};

/** Parse a duration to milliseconds. Accepts a number (ms) or a string like "15m", "300s", "14d". */
export function toMs(duration: string | number): number {
    if (typeof duration === "number") return duration;
    const match = /^(\d+)\s*(ms|s|m|h|d)$/.exec(duration.trim());
    if (!match) {
        throw new Error(`Invalid duration: ${duration}`);
    }
    const [, value, unit] = match;
    return Number(value) * UNIT_MS[unit];
}

/** A new Date offset from `base` by a duration (number ms or "15m"/"14d" etc.). */
export function addTime(base: Date, duration: string | number): Date {
    return new Date(base.getTime() + toMs(duration));
}

/** Current Unix time in whole seconds (JWT `iat`/`exp` scale). */
export function nowSec(): number {
    return Math.floor(Date.now() / 1000);
}

/** True if the given instant is strictly in the past. */
export function isPast(date: Date): boolean {
    return date.getTime() < Date.now();
}
