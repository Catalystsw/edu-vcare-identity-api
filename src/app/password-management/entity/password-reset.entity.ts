/**
 * Plain domain entity for a `password_resets` row. No decorators, no DB knowledge, no
 * framework imports (§5). The repository maps rows to this; only the SHA-256 `token`
 * hash is ever held (never the raw token). `usedAt === null` means the token is still
 * outstanding (single-use, consumed once).
 */
export class PasswordResetEntity {
    id!: number;
    userId!: number;
    token!: string;
    expiresAt!: Date;
    usedAt!: Date | null;
    createdAt!: Date;

    constructor(data: Partial<PasswordResetEntity>) {
        Object.assign(this, data);
    }
}
