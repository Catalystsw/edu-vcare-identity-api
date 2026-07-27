import type {Redis} from "ioredis";
import type {CacheProvider} from "./cache.interface";

/**
 * Redis-backed CacheProvider. Framework-free: the ioredis client is injected by
 * the constructor (wired in lib/di), so pkg imports nothing from app/lib/env.
 */
export class RedisCache implements CacheProvider {
    constructor(private readonly client: Redis) {}

    async get(key: string): Promise<string | null> {
        return this.client.get(key);
    }

    async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
        if (ttlSeconds && ttlSeconds > 0) {
            await this.client.set(key, value, "EX", ttlSeconds);
        } else {
            await this.client.set(key, value);
        }
    }

    async del(key: string): Promise<void> {
        await this.client.del(key);
    }

    async setNX(key: string, value: string, ttlSeconds: number): Promise<boolean> {
        const res = await this.client.set(key, value, "EX", ttlSeconds, "NX");
        return res === "OK";
    }
}
