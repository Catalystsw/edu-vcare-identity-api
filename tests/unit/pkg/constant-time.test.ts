import {timingSafeEqualStr} from "../../../src/pkg/crypto/constant-time";

describe("pkg/crypto/constant-time", () => {
    it("returns true for equal strings", () => {
        expect(timingSafeEqualStr("s3cr3t-value", "s3cr3t-value")).toBe(true);
    });

    it("returns false for same-length but different strings", () => {
        expect(timingSafeEqualStr("aaaaaa", "aaaaab")).toBe(false);
    });

    it("returns false (never throws) for length-mismatched strings", () => {
        expect(() => timingSafeEqualStr("short", "a-much-longer-secret")).not.toThrow();
        expect(timingSafeEqualStr("short", "a-much-longer-secret")).toBe(false);
    });

    it("treats two empty strings as equal", () => {
        expect(timingSafeEqualStr("", "")).toBe(true);
    });
});
