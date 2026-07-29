import {parseIdParam} from "../../../src/lib/http/parse-id-param";
import {AppError} from "../../../src/lib/error/AppError";

describe("lib/http/parse-id-param", () => {
    it("parses a positive-integer string to a number", () => {
        expect(parseIdParam("42")).toBe(42);
        expect(parseIdParam("1")).toBe(1);
    });

    it("parses the largest safe integer", () => {
        expect(parseIdParam(String(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
    });

    it.each([
        "abc",
        "",
        "0",
        "-1",
        "1.5",
        "NaN",
        "1e3", // exponent form — Number() would coerce to 1000
        "0x10", // hex — Number() would coerce to 16
        " 42", // leading whitespace
        "42 ", // trailing whitespace
        "+42", // explicit sign
        "007", // leading zero (non-canonical)
        "9007199254740993", // > Number.MAX_SAFE_INTEGER — cannot be represented exactly
        undefined,
    ])("throws a 400 ValidationError AppError for %p", (raw) => {
        let thrown: unknown;
        try {
            parseIdParam(raw as string | undefined);
        } catch (err) {
            thrown = err;
        }
        expect(thrown).toBeInstanceOf(AppError);
        expect((thrown as AppError).statusCode).toBe(400);
        expect((thrown as AppError).code).toBe("ValidationError");
    });

    it("rejects an array param (repeated query/path value)", () => {
        expect(() => parseIdParam(["1", "2"])).toThrow(AppError);
    });
});
