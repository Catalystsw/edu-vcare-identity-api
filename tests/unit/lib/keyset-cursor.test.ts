import {encodeKeysetCursor, decodeKeysetCursor} from "../../../src/lib/http/pagination/keyset-cursor";

describe("lib/http/pagination/keyset-cursor", () => {
    it("round-trips a full-precision (microsecond) timestamp + id", () => {
        const cursor = encodeKeysetCursor("2026-07-28T10:00:00.500456Z", 21);
        expect(decodeKeysetCursor(cursor)).toEqual({createdAt: "2026-07-28T10:00:00.500456Z", id: 21});
    });

    it("returns null for a non-timestamp createdAt (would 500 at Postgres otherwise)", () => {
        // The exact regression: `not-a-timestamp|1` used to decode and reach the keyset
        // predicate, where Postgres 500s casting it to timestamptz.
        const forged = encodeKeysetCursor("not-a-timestamp", 1);
        expect(decodeKeysetCursor(forged)).toBeNull();
    });

    it("returns null for a millisecond (non-microsecond) timestamp — wrong precision", () => {
        expect(decodeKeysetCursor(encodeKeysetCursor("2026-07-28T10:00:00.500Z", 1))).toBeNull();
    });

    it("returns null for a well-formed shape but impossible calendar instant", () => {
        expect(decodeKeysetCursor(encodeKeysetCursor("2026-13-99T99:99:99.000000Z", 1))).toBeNull();
    });

    it.each([
        "", // empty
        "not-base64-with-no-separator",
        Buffer.from("2026-07-28T10:00:00.000000Z|0", "utf8").toString("base64url"), // id <= 0
        Buffer.from("2026-07-28T10:00:00.000000Z|-1", "utf8").toString("base64url"),
        Buffer.from("2026-07-28T10:00:00.000000Z|1.5", "utf8").toString("base64url"),
        Buffer.from("2026-07-28T10:00:00.000000Z|abc", "utf8").toString("base64url"),
    ])("returns null for the malformed cursor %p", (cursor) => {
        expect(decodeKeysetCursor(cursor)).toBeNull();
    });
});
