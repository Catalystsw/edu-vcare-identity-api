/**
 * Plain domain entity for a `refresh_tokens` row (a session). No decorators, no DB
 * knowledge, no framework imports (§5). The repository maps rows to this; the
 * response DTO maps it to the wire shape. `tokenHash` and `familyId` are internal —
 * `tokenHash` is used only for the `isCurrent` comparison inside the service and is
 * NEVER exposed on the wire; `familyId` drives reuse-detection family revocation.
 * `isCurrent` is resolved by the service (default false) — it is not a DB column.
 */
export class SessionEntity {
    id!: number;
    publicId!: string;
    userId!: number;
    tokenHash!: string;
    familyId!: string;
    expiresAt!: Date;
    revokedAt!: Date | null;
    deviceInfo!: string | null;
    createdAt!: Date;
    isCurrent = false;

    constructor(data: Partial<SessionEntity>) {
        Object.assign(this, data);
    }
}
