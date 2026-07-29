import {IsNotEmpty, IsString, MaxLength} from "class-validator";

/**
 * POST /auth/verify-email body (mirrors `TokenRequest`, spec §3.1). An empty/non-
 * string/missing token is a `400 ValidationError` (malformed); a well-formed but
 * unknown/expired/consumed token is `410 TokenExpiredOrUsed` (not a validation error).
 */
export class VerifyEmailRequestDto {
    @IsString()
    @IsNotEmpty()
    @MaxLength(512)
    token!: string;
}
