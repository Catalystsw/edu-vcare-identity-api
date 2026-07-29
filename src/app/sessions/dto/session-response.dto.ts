import type {SessionEntity} from "../entity/session.entity";

/**
 * Public wire shape of an active session (mirrors `Session` in the contract). Built
 * via the static `from(entity)`. `id` is the session's PUBLIC id
 * (`refresh_tokens.public_id`), never the row PK; `tokenHash`/`familyId` are internal
 * and never serialized. `current` is the service-resolved `isCurrent` flag (§4.2).
 */
export class SessionResponseDto {
    id!: string;
    deviceInfo!: string | null;
    createdAt!: string;
    expiresAt!: string;
    current!: boolean;

    static from(session: SessionEntity): SessionResponseDto {
        const dto = new SessionResponseDto();
        dto.id = session.publicId;
        dto.deviceInfo = session.deviceInfo ?? null;
        dto.createdAt = session.createdAt.toISOString();
        dto.expiresAt = session.expiresAt.toISOString();
        dto.current = session.isCurrent;
        return dto;
    }
}
