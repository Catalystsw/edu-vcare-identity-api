import {validateBody} from "../../../src/lib/validation/validate";
import {AppError} from "../../../src/lib/error/AppError";
import {ForgotPasswordRequestDto} from "../../../src/app/password-management/dto/forgot-password-request.dto";
import {ResetPasswordRequestDto} from "../../../src/app/password-management/dto/reset-password-request.dto";
import {ChangePasswordRequestDto} from "../../../src/app/password-management/dto/change-password-request.dto";

/**
 * Unit: request-DTO validation for the three password-management endpoints (§12). A
 * malformed body is a `400 ValidationError` (the "malformed" case), distinct from a
 * well-formed-but-unusable token (→ 410) or a wrong current password (→ 401), which the
 * service resolves.
 */

async function expectValidationError(promise: Promise<unknown>): Promise<void> {
    const err = await promise.then(() => null).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).statusCode).toBe(400);
    expect((err as AppError).code).toBe("ValidationError");
}

describe("password-management DTO validation (validateBody)", () => {
    describe("ForgotPasswordRequestDto", () => {
        it("should accept a well-formed email", async () => {
            const dto = await validateBody(ForgotPasswordRequestDto, {email: "user@example.com"});
            expect(dto.email).toBe("user@example.com");
        });

        it("should reject a malformed email with 400 ValidationError", async () => {
            await expectValidationError(validateBody(ForgotPasswordRequestDto, {email: "not-an-email"}));
        });

        it("should reject a missing email with 400 ValidationError", async () => {
            await expectValidationError(validateBody(ForgotPasswordRequestDto, {}));
        });
    });

    describe("ResetPasswordRequestDto", () => {
        it("should accept a well-formed token + password", async () => {
            const dto = await validateBody(ResetPasswordRequestDto, {
                token: "a".repeat(64),
                password: "supersecret",
            });
            expect(dto.token).toBe("a".repeat(64));
            expect(dto.password).toBe("supersecret");
        });

        it("should reject a missing token with 400 ValidationError (malformed body)", async () => {
            await expectValidationError(validateBody(ResetPasswordRequestDto, {password: "supersecret"}));
        });

        it("should reject an empty token with 400 ValidationError", async () => {
            await expectValidationError(validateBody(ResetPasswordRequestDto, {token: "", password: "supersecret"}));
        });

        it("should reject a token over the 512-char cap with 400 ValidationError", async () => {
            await expectValidationError(
                validateBody(ResetPasswordRequestDto, {token: "a".repeat(513), password: "supersecret"}),
            );
        });

        it("should reject a too-short password (<8) with 400 ValidationError", async () => {
            await expectValidationError(validateBody(ResetPasswordRequestDto, {token: "tok", password: "short"}));
        });

        it("should reject a too-long password (>128) with 400 ValidationError", async () => {
            await expectValidationError(
                validateBody(ResetPasswordRequestDto, {token: "tok", password: "a".repeat(129)}),
            );
        });
    });

    describe("ChangePasswordRequestDto", () => {
        it("should accept a well-formed current + new password", async () => {
            const dto = await validateBody(ChangePasswordRequestDto, {
                currentPassword: "currentpw1",
                newPassword: "brand-new-pw",
            });
            expect(dto.currentPassword).toBe("currentpw1");
            expect(dto.newPassword).toBe("brand-new-pw");
        });

        it("should reject a missing currentPassword with 400 ValidationError", async () => {
            await expectValidationError(validateBody(ChangePasswordRequestDto, {newPassword: "brand-new-pw"}));
        });

        it("should reject a missing newPassword with 400 ValidationError", async () => {
            await expectValidationError(validateBody(ChangePasswordRequestDto, {currentPassword: "currentpw1"}));
        });

        it("should reject a too-short newPassword (<8) with 400 ValidationError", async () => {
            await expectValidationError(
                validateBody(ChangePasswordRequestDto, {currentPassword: "currentpw1", newPassword: "short"}),
            );
        });
    });
});
