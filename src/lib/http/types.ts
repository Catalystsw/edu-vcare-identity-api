import type {Request} from "express";

/** Options for the Redis-backed `rateLimit` middleware (§14). */
export interface RateLimitOptions {
    /** Sliding fixed window length in milliseconds. */
    windowMs: number;
    /** Max requests allowed per key within the window. */
    max: number;
    /** Derives the rate-limit bucket key from the request (e.g. IP, or IP+email). */
    keyBy: (req: Request) => string;
    /**
     * When true, a Redis outage REJECTS the request (fail-closed) instead of allowing it.
     * Use on credential-verification surfaces (login, service-token exchange) where a
     * Redis outage must not open the door to unthrottled credential attempts (A04/A07).
     * Defaults to false (fail-open) to keep non-credential surfaces available (§11).
     */
    failClosed?: boolean;
}
