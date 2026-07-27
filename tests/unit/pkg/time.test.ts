import {toMs, addTime, nowSec, isPast} from "../../../src/pkg/utils/time";

describe("pkg/utils/time", () => {
    describe("toMs", () => {
        it("passes through a number", () => {
            expect(toMs(1500)).toBe(1500);
        });
        it.each([
            ["500ms", 500],
            ["30s", 30_000],
            ["15m", 900_000],
            ["2h", 7_200_000],
            ["14d", 1_209_600_000],
        ])("parses %s", (input, expected) => {
            expect(toMs(input)).toBe(expected);
        });
        it("throws on an invalid duration", () => {
            expect(() => toMs("nope")).toThrow();
        });
    });

    it("addTime offsets a base date", () => {
        const base = new Date("2026-07-23T00:00:00.000Z");
        expect(addTime(base, "15m").toISOString()).toBe("2026-07-23T00:15:00.000Z");
    });

    it("nowSec returns whole seconds", () => {
        const s = nowSec();
        expect(Number.isInteger(s)).toBe(true);
        expect(s).toBeGreaterThan(1_700_000_000);
    });

    it("isPast distinguishes past from future", () => {
        expect(isPast(new Date(Date.now() - 1000))).toBe(true);
        expect(isPast(new Date(Date.now() + 60_000))).toBe(false);
    });
});
