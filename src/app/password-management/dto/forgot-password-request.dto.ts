import {IsEmail} from "class-validator";

/**
 * POST /auth/forgot-password body (mirrors `EmailRequest`, spec §3.1). Only a malformed
 * email is a `400 ValidationError`; every well-formed email yields an identical `200`
 * whether or not the account exists (no account enumeration, decision 6).
 */
export class ForgotPasswordRequestDto {
    @IsEmail()
    email!: string;
}
