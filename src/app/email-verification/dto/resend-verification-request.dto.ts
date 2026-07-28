import {IsEmail} from "class-validator";

/**
 * POST /auth/resend-verification body (mirrors `EmailRequest`, spec §3.2). Only a
 * malformed email is a `400 ValidationError`; every well-formed email yields an
 * identical `200` (no account enumeration, decision 5).
 */
export class ResendVerificationRequestDto {
    @IsEmail()
    email!: string;
}
