import {IsNotEmpty, IsString, MaxLength, MinLength} from "class-validator";

/**
 * POST /auth/reset-password body (mirrors `ResetPasswordRequest`, spec §3.2). A missing/
 * empty `token` or a short/long `password` is a `400 ValidationError` (malformed); a
 * well-formed but unknown/expired/used token is `410 TokenExpiredOrUsed` (resolved in the
 * service, not a validation error). There is deliberately NO user id / email field — the
 * target user is resolved server-side from the token row (§7).
 */
export class ResetPasswordRequestDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(512)
    token!: string;

    @IsString()
    @MinLength(8)
    @MaxLength(128)
    password!: string;
}
