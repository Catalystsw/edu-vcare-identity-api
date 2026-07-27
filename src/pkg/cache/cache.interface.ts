/**
 * Framework-free cache abstraction (pkg — no app/lib imports). The Redis-backed
 * implementation lives in ./redis.ts; app code depends on this interface via DI.
 */
export interface CacheProvider {
    get(key: string): Promise<string | null>;
    /** Set a value with an optional TTL in seconds. */
    set(key: string, value: string, ttlSeconds?: number): Promise<void>;
    del(key: string): Promise<void>;
    /** Set only if the key does not already exist; returns true if it was set. */
    setNX(key: string, value: string, ttlSeconds: number): Promise<boolean>;
}
