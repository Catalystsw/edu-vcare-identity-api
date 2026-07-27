/** Unit tests — mock collaborators, no real DB/Redis (§12). Fast (<100ms each). */
module.exports = {
    preset: "ts-jest",
    testEnvironment: "node",
    roots: ["<rootDir>/tests/unit"],
    setupFiles: ["<rootDir>/tests/setup.ts"],
    moduleFileExtensions: ["ts", "js", "json"],
    clearMocks: true,
};
