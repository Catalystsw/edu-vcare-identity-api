import {validateBody} from "../../../src/lib/validation/validate";
import {AppError} from "../../../src/lib/error/AppError";
import {RegisterRequestDto} from "../../../src/app/auth/dto/register-request.dto";
import {LoginRequestDto} from "../../../src/app/auth/dto/login-request.dto";
import {UpdateMeRequestDto} from "../../../src/app/auth/dto/update-me-request.dto";
import {UserResponseDto} from "../../../src/app/auth/dto/user-response.dto";
import {UserEntity} from "../../../src/app/auth/entity/user.entity";
import {Role, Status} from "../../../src/app/auth/enums";

const validRegister = {
    email: "new@example.com",
    password: "supersecret",
    fullName: "New User",
    role: "patient",
    timezone: "UTC",
    locale: "en",
};

async function expectValidationError(promise: Promise<unknown>): Promise<void> {
    const err = await promise.then(() => null).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).statusCode).toBe(400);
    expect((err as AppError).code).toBe("ValidationError");
}

describe("auth DTO validation (validateBody)", () => {
    describe("RegisterRequestDto", () => {
        it("should accept a valid patient registration", async () => {
            const dto = await validateBody(RegisterRequestDto, validRegister);
            expect(dto.email).toBe("new@example.com");
            expect(dto.role).toBe(Role.Patient);
        });

        it("should accept a doctor registration", async () => {
            const dto = await validateBody(RegisterRequestDto, {...validRegister, role: "doctor"});
            expect(dto.role).toBe(Role.Doctor);
        });

        it("should reject role=admin with 400 ValidationError and never create a user (rule 13)", async () => {
            await expectValidationError(validateBody(RegisterRequestDto, {...validRegister, role: "admin"}));
        });

        it("should reject a malformed email with 400", async () => {
            await expectValidationError(validateBody(RegisterRequestDto, {...validRegister, email: "not-an-email"}));
        });

        it("should reject a password shorter than 8 chars with 400", async () => {
            await expectValidationError(validateBody(RegisterRequestDto, {...validRegister, password: "short"}));
        });

        it("should reject an unknown/forbidden extra key with 400", async () => {
            await expectValidationError(validateBody(RegisterRequestDto, {...validRegister, status: "active"}));
        });
    });

    describe("LoginRequestDto", () => {
        it("should accept valid credentials", async () => {
            const dto = await validateBody(LoginRequestDto, {email: "u@example.com", password: "supersecret"});
            expect(dto.email).toBe("u@example.com");
        });

        it("should reject a missing password with 400", async () => {
            await expectValidationError(validateBody(LoginRequestDto, {email: "u@example.com"}));
        });
    });

    describe("UpdateMeRequestDto", () => {
        it("should accept a profile-only patch", async () => {
            const dto = await validateBody(UpdateMeRequestDto, {fullName: "Renamed", timezone: "Europe/Berlin"});
            expect(dto.fullName).toBe("Renamed");
        });

        it("should accept an explicit null phone/avatarUrl (nullable fields)", async () => {
            const dto = await validateBody(UpdateMeRequestDto, {phone: null, avatarUrl: null});
            expect(dto.phone).toBeNull();
            expect(dto.avatarUrl).toBeNull();
        });

        it("should reject a role key with 400 (rule 10 — cannot change role)", async () => {
            await expectValidationError(validateBody(UpdateMeRequestDto, {role: "admin"}));
        });

        it("should reject a status key with 400 (rule 10 — cannot change status)", async () => {
            await expectValidationError(validateBody(UpdateMeRequestDto, {status: "active"}));
        });

        it("should reject an email key with 400 (rule 10 — cannot change email)", async () => {
            await expectValidationError(validateBody(UpdateMeRequestDto, {email: "hijack@example.com"}));
        });

        it("should reject an emailVerifiedAt key with 400 (rule 10 — cannot self-verify)", async () => {
            await expectValidationError(
                validateBody(UpdateMeRequestDto, {emailVerifiedAt: "2026-07-28T00:00:00Z"}),
            );
        });

        it("should reject a malformed avatarUrl with 400", async () => {
            await expectValidationError(validateBody(UpdateMeRequestDto, {avatarUrl: "not a url"}));
        });
    });
});

describe("UserResponseDto.from", () => {
    function entity(overrides: Partial<UserEntity> = {}): UserEntity {
        return new UserEntity({
            id: 1,
            publicId: "pub-1",
            email: "u@example.com",
            phone: null,
            passwordHash: "argon2id$SECRET-HASH",
            fullName: "U",
            avatarUrl: null,
            role: Role.Patient,
            status: Status.Pending,
            emailVerifiedAt: null,
            timezone: "UTC",
            locale: "en",
            createdAt: new Date("2026-07-28T00:00:00Z"),
            updatedAt: new Date("2026-07-28T00:00:00Z"),
            deletedAt: null,
            ...overrides,
        });
    }

    it("should never serialize passwordHash to the wire (rule 1)", () => {
        const dto = UserResponseDto.from(entity());
        expect(dto).not.toHaveProperty("passwordHash");
        expect(JSON.stringify(dto)).not.toContain("SECRET-HASH");
    });

    it("should expose both internal id and public id per the contract", () => {
        const dto = UserResponseDto.from(entity({id: 55, publicId: "pub-55"}));
        expect(dto.id).toBe(55);
        expect(dto.publicId).toBe("pub-55");
    });

    it("should serialize timestamps as ISO strings and null emailVerifiedAt when unverified", () => {
        const dto = UserResponseDto.from(entity());
        expect(dto.createdAt).toBe("2026-07-28T00:00:00.000Z");
        expect(dto.emailVerifiedAt).toBeNull();
    });
});
