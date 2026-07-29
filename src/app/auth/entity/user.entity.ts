import type {Role, Status} from "../enums";

/**
 * Plain domain entity for a user row. No decorators, no DB knowledge, no framework
 * imports (§5). Repositories map rows to this; response DTOs map this to the wire
 * shape and NEVER include `passwordHash`.
 */
export class UserEntity {
    id!: number;
    publicId!: string;
    email!: string;
    phone!: string | null;
    passwordHash!: string;
    fullName!: string;
    avatarUrl!: string | null;
    role!: Role;
    status!: Status;
    emailVerifiedAt!: Date | null;
    timezone!: string;
    locale!: string;
    createdAt!: Date;
    updatedAt!: Date;
    deletedAt!: Date | null;

    constructor(data: Partial<UserEntity>) {
        Object.assign(this, data);
    }
}
