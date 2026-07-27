/** Integration tests — real HTTP via supertest against real services (§12). */
module.exports = {
    preset: "ts-jest",
    testEnvironment: "node",
    roots: ["<rootDir>/tests/integration"],
    setupFiles: ["<rootDir>/tests/setup.ts"],
    moduleFileExtensions: ["ts", "js", "json"],
    testTimeout: 30000,
    clearMocks: true,
};
