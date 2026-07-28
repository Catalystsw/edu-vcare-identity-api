import {SessionResponseDto} from "../../../src/app/sessions/dto/session-response.dto";
import {SessionEntity} from "../../../src/app/sessions/entity/session.entity";

/** A session entity carrying the internal-only secrets that MUST NOT reach the wire. */
function sessionEntity(overrides: Partial<SessionEntity> = {}): SessionEntity {
    return new SessionEntity({
        id: 7,
        publicId: "11111111-2222-3333-4444-555555555555",
        userId: 42,
        tokenHash: "SHA256-SECRET-TOKEN-HASH",
        familyId: "FAMILY-SECRET-UUID",
        expiresAt: new Date("2026-08-27T00:00:00Z"),
        revokedAt: null,
        deviceInfo: "Chrome on macOS",
        createdAt: new Date("2026-07-28T00:00:00Z"),
        isCurrent: true,
        ...overrides,
    });
}

describe("SessionResponseDto", () => {
    it("should map to the contract's Session shape (id=publicId, ISO timestamps, current flag)", () => {
        const dto = SessionResponseDto.from(sessionEntity());

        expect(dto).toEqual({
            id: "11111111-2222-3333-4444-555555555555",
            deviceInfo: "Chrome on macOS",
            createdAt: "2026-07-28T00:00:00.000Z",
            expiresAt: "2026-08-27T00:00:00.000Z",
            current: true,
        });
    });

    it("should NEVER serialize token_hash, family_id, the row PK, user_id, or revoked_at", () => {
        const dto = SessionResponseDto.from(sessionEntity());
        const serialized = JSON.stringify(dto);

        expect(serialized).not.toContain("SECRET");
        expect(serialized).not.toContain("SHA256-SECRET-TOKEN-HASH");
        expect(serialized).not.toContain("FAMILY-SECRET-UUID");
        expect(dto).not.toHaveProperty("tokenHash");
        expect(dto).not.toHaveProperty("familyId");
        expect(dto).not.toHaveProperty("userId");
        expect(dto).not.toHaveProperty("revokedAt");
        // `id` is the PUBLIC id, never the numeric row PK.
        expect(dto.id).not.toBe(7);
    });

    it("should pass a null deviceInfo through unchanged", () => {
        const dto = SessionResponseDto.from(sessionEntity({deviceInfo: null}));
        expect(dto.deviceInfo).toBeNull();
    });

    it("should default current to false for a session the caller is not on", () => {
        const dto = SessionResponseDto.from(sessionEntity({isCurrent: false}));
        expect(dto.current).toBe(false);
    });
});
