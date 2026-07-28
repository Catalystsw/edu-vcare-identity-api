import {parseIdParam} from "../../../src/lib/http/parse-id-param";
import {AppError} from "../../../src/lib/error/AppError";

describe("lib/http/parse-id-param", () => {
    it("parses a positive-integer string to a number", () => {
        expect(parseIdParam("42")).toBe(42);
        expect(parseIdParam("1")).toBe(1);
    });

    it.each(["abc", "", "0", "-1", "1.5", "NaN", undefined])(
        "throws a 400 ValidationError AppError for %p",
        (raw) => {
            let thrown: unknown;
            try {
                parseIdParam(raw as string | undefined);
            } catch (err) {
                thrown = err;
            }
            expect(thrown).toBeInstanceOf(AppError);
            expect((thrown as AppError).statusCode).toBe(400);
            expect((thrown as AppError).code).toBe("ValidationError");
        },
    );
});
