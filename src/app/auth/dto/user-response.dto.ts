import type {UserEntity} from "../entity/user.entity";
import type {Role, Status} from "../enums";

/**
 * Public wire shape of a user (mirrors `User` in the contract). Built via the
 * static `from(entity)` — it NEVER includes `passwordHash` (§4 rule 1). Follows
 * the contract by exposing both the internal `id` and the external `publicId`
 * (spec §9 contract-vs-data-model note).
 */
export class UserResponseDto {
    id!: number;
    publicId!: string;
    email!: string;
    phone!: string | null;
    fullName!: string;
    avatarUrl!: string | null;
    role!: Role;
    status!: Status;
    emailVerifiedAt!: string | null;
    timezone!: string;
    locale!: string;
    createdAt!: string;
    updatedAt!: string;

    static from(user: UserEntity): UserResponseDto {
        const dto = new UserResponseDto();
        dto.id = user.id;
        dto.publicId = user.publicId;
        dto.email = user.email;
        dto.phone = user.phone ?? null;
        dto.fullName = user.fullName;
        dto.avatarUrl = user.avatarUrl ?? null;
        dto.role = user.role;
        dto.status = user.status;
        dto.emailVerifiedAt = user.emailVerifiedAt ? user.emailVerifiedAt.toISOString() : null;
        dto.timezone = user.timezone;
        dto.locale = user.locale;
        dto.createdAt = user.createdAt.toISOString();
        dto.updatedAt = user.updatedAt.toISOString();
        return dto;
    }
}
