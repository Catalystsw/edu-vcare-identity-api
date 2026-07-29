import {validateBody} from "../../../src/lib/validation/validate";
import {AppError} from "../../../src/lib/error/AppError";
import {VerifyEmailRequestDto} from "../../../src/app/email-verification/dto/verify-email-request.dto";
import {ResendVerificationRequestDto} from "../../../src/app/email-verification/dto/resend-verification-request.dto";

/**
 * Unit: request-DTO validation for the two email-verification endpoints (§12). A
 * malformed body is a `400 ValidationError` (the "malformed" case), distinct from a
 * well-formed-but-unusable token, which the service turns into a `410`.
 */

async function expectValidationError(promise: Promise<unknown>): Promise<void> {
    const err = await promise.then(() => null).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).statusCode).toBe(400);
    expect((err as AppError).code).toBe("ValidationError");
}

describe("email-verification DTO validation (validateBody)", () => {
    describe("VerifyEmailRequestDto", () => {
        it("should accept a well-formed token", async () => {
            const dto = await validateBody(VerifyEmailRequestDto, {token: "a".repeat(64)});
            expect(dto.token).toBe("a".repeat(64));
        });

        it("should reject a missing token with 400 ValidationError (malformed body)", async () => {
            await expectValidationError(validateBody(VerifyEmailRequestDto, {}));
        });

        it("should reject an empty token with 400 ValidationError", async () => {
            await expectValidationError(validateBody(VerifyEmailRequestDto, {token: ""}));
        });

        it("should reject a non-string token with 400 ValidationError", async () => {
            await expectValidationError(validateBody(VerifyEmailRequestDto, {token: 12345}));
        });

        it("should reject a token over the 512-char cap with 400 ValidationError", async () => {
            await expectValidationError(validateBody(VerifyEmailRequestDto, {token: "a".repeat(513)}));
        });
    });

    describe("ResendVerificationRequestDto", () => {
        it("should accept a well-formed email", async () => {
            const dto = await validateBody(ResendVerificationRequestDto, {email: "user@example.com"});
            expect(dto.email).toBe("user@example.com");
        });

        it("should reject a malformed email with 400 ValidationError", async () => {
            await expectValidationError(validateBody(ResendVerificationRequestDto, {email: "not-an-email"}));
        });

        it("should reject a missing email with 400 ValidationError", async () => {
            await expectValidationError(validateBody(ResendVerificationRequestDto, {}));
        });
    });
});
