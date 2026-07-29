import "reflect-metadata";
import path from "path";
import {generateKeyPairSync} from "crypto";
import {config} from "dotenv";

// Load .env.test if present (local dev). dotenv does NOT override already-set vars.
config({path: path.resolve(__dirname, "../.env.test")});

// Provision any MISSING required env vars with throwaway test values so the unit
// suite runs WITHOUT a .env.test on disk (CI, fresh clone). No infra mocks live here
// (§12) — unit tests mock DB/Redis; these values only satisfy env-schema validation
// and provide real RS256 keypairs for JWT sign/verify tests. A local .env.test or
// CI-provided secrets always win — we only fill the gaps.
function rsaPem(): {privateKey: string; publicKey: string} {
    return generateKeyPairSync("rsa", {
        modulusLength: 2048,
        publicKeyEncoding: {type: "spki", format: "pem"},
        privateKeyEncoding: {type: "pkcs8", format: "pem"},
    });
}

const access = rsaPem();
const service = rsaPem();

const testDefaults: Record<string, string> = {
    NODE_ENV: "test",
    DATABASE_URL: "postgres://postgres:postgres@localhost:5432/vcare_identity_test",
    REDIS_URL: "redis://localhost:6379",
    JWT_ACCESS_PRIVATE_KEY: access.privateKey,
    JWT_ACCESS_PUBLIC_KEY: access.publicKey,
    JWT_ACCESS_TTL: "15m",
    REFRESH_TTL_DAYS: "14",
    ARGON2_MEMORY_KIB: "19456",
    ARGON2_TIME_COST: "2",
    ARGON2_PARALLELISM: "1",
    SERVICE_JWT_PRIVATE_KEY: service.privateKey,
    SERVICE_JWT_PUBLIC_KEY: service.publicKey,
    SERVICE_TOKEN_TTL: "300s",
    SERVICE_CLIENT_ID: "care-service",
    SERVICE_CLIENT_SECRET: "test-secret",
    COOKIE_SECURE: "false",
    CORS_ORIGINS: "http://localhost:3000",
};

for (const [key, value] of Object.entries(testDefaults)) {
    if (!process.env[key]) {
        process.env[key] = value;
    }
}
