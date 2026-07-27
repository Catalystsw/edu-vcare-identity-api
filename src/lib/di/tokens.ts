/** DI tokens (§8). `Symbol.for()` so the same token resolves across modules. */
export const TOKENS = {
    Logger: Symbol.for("Logger"),
    Db: Symbol.for("Db"),
    Redis: Symbol.for("Redis"),
    Cache: Symbol.for("Cache"),
} as const;
