/**
 * Plain domain entity for an `email_verifications` row. No decorators, no DB
 * knowledge, no framework imports (§5). The repository maps rows to this; only the
 * SHA-256 `token` hash is ever held (never the raw token). `verifiedAt === null`
 * means the token is still outstanding.
 */
export class EmailVerificationEntity {
    id!: number;
    userId!: number;
    token!: string;
    expiresAt!: Date;
    verifiedAt!: Date | null;
    createdAt!: Date;

    constructor(data: Partial<EmailVerificationEntity>) {
        Object.assign(this, data);
    }
}
