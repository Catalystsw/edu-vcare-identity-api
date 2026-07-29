/**
 * env.ts validates process.env at import time. Each case re-imports it in a fresh module
 * registry (jest.isolateModules) with a tweaked process.env, then restores the original.
 * The base env is already populated by tests/setup.ts, so we only override the var under test.
 */
const ENV_PATH = "../../../src/lib/config/env";

function loadEnvWith(overrides: Record<string, string | undefined>): () => void {
    return () => {
        const saved: Record<string, string | undefined> = {};
        for (const key of Object.keys(overrides)) {
            saved[key] = process.env[key];
            if (overrides[key] === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = overrides[key];
            }
        }
        try {
            jest.isolateModules(() => {
                // eslint-disable-next-line @typescript-eslint/no-require-imports -- isolateModules needs a sync re-import; import() is async
                require(ENV_PATH);
            });
        } finally {
            for (const [key, value] of Object.entries(saved)) {
                if (value === undefined) {
                    delete process.env[key];
                } else {
                    process.env[key] = value;
                }
            }
        }
    };
}

describe("env schema", () => {
    it("refuses to boot in production when COOKIE_SECURE is not 'true' (A02/A05)", () => {
        expect(loadEnvWith({NODE_ENV: "production", COOKIE_SECURE: "false"})).toThrow(/COOKIE_SECURE/);
    });

    it("boots in production when COOKIE_SECURE is 'true'", () => {
        expect(loadEnvWith({NODE_ENV: "production", COOKIE_SECURE: "true"})).not.toThrow();
    });

    it("fails startup on a non-numeric argon2 param (never coerces to NaN)", () => {
        expect(loadEnvWith({ARGON2_MEMORY_KIB: "not-a-number"})).toThrow();
    });

    it("fails startup when an argon2 param is below its security floor", () => {
        expect(loadEnvWith({ARGON2_MEMORY_KIB: "1024"})).toThrow();
    });

    it("accepts the test defaults (NODE_ENV=test, COOKIE_SECURE=false)", () => {
        expect(loadEnvWith({})).not.toThrow();
    });
});
