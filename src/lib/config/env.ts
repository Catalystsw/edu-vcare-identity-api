import path from "path";
import {config} from "dotenv";
import {z} from "zod";

// Load .env from the repo root (two levels up from dist/lib/config or src/lib/config).
config({path: path.resolve(__dirname, "../../../.env")});

// PEM keys are stored on a single line with escaped "\n"; restore real newlines.
const pemKey = z.string().min(1).transform((v) => v.replace(/\\n/g, "\n"));

const schema = z.object({
    NODE_ENV: z.string().default("development"),
    PORT: z.string().default("3000"),

    // Secrets — NO defaults.
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),

    JWT_ACCESS_PRIVATE_KEY: pemKey,
    JWT_ACCESS_PUBLIC_KEY: pemKey,
    JWT_ACCESS_TTL: z.string().default("15m"),
    REFRESH_TTL_DAYS: z.string().default("14"),

    // Bounded so a misconfig cannot silently weaken hashing (A02). A non-numeric value
    // fails startup (NaN is not a valid number) rather than coercing to NaN at runtime.
    // Minimums track the OWASP argon2id floor (memory ≥ 19 MiB, time ≥ 2, parallelism ≥ 1).
    ARGON2_MEMORY_KIB: z.coerce.number().int().min(19456),
    ARGON2_TIME_COST: z.coerce.number().int().min(2),
    ARGON2_PARALLELISM: z.coerce.number().int().min(1),

    SERVICE_JWT_PRIVATE_KEY: pemKey,
    SERVICE_JWT_PUBLIC_KEY: pemKey,
    SERVICE_TOKEN_TTL: z.string().default("300s"),
    SERVICE_CLIENT_ID: z.string().min(1),
    SERVICE_CLIENT_SECRET: z.string().min(1),

    COOKIE_SECURE: z.string().default("false"),
    COOKIE_DOMAIN: z.string().optional(),
    CORS_ORIGINS: z.string().default("http://localhost:3000"),
}).superRefine((val, ctx) => {
    // In production the access-token cookie MUST be Secure (A02/A05) — refuse to boot
    // with COOKIE_SECURE=false so a prod deploy can never ship cookies over plaintext.
    if (val.NODE_ENV === "production" && val.COOKIE_SECURE !== "true") {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["COOKIE_SECURE"],
            message: 'COOKIE_SECURE must be "true" when NODE_ENV=production',
        });
    }
});

const parsed = schema.parse(process.env);

export const env = {
    nodeEnv: parsed.NODE_ENV,
    isProduction: parsed.NODE_ENV === "production",
    port: Number(parsed.PORT),

    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,

    jwt: {
        accessPrivateKey: parsed.JWT_ACCESS_PRIVATE_KEY,
        accessPublicKey: parsed.JWT_ACCESS_PUBLIC_KEY,
        accessTtl: parsed.JWT_ACCESS_TTL,
        refreshTtlDays: Number(parsed.REFRESH_TTL_DAYS),
    },

    argon2: {
        memoryKib: parsed.ARGON2_MEMORY_KIB,
        timeCost: parsed.ARGON2_TIME_COST,
        parallelism: parsed.ARGON2_PARALLELISM,
    },

    serviceAuth: {
        privateKey: parsed.SERVICE_JWT_PRIVATE_KEY,
        publicKey: parsed.SERVICE_JWT_PUBLIC_KEY,
        tokenTtl: parsed.SERVICE_TOKEN_TTL,
        clientId: parsed.SERVICE_CLIENT_ID,
        clientSecret: parsed.SERVICE_CLIENT_SECRET,
    },

    cookie: {
        secure: parsed.COOKIE_SECURE === "true",
        domain: parsed.COOKIE_DOMAIN,
    },

    cors: {
        origins: parsed.CORS_ORIGINS.split(",").map((o) => o.trim()),
    },
} as const;
