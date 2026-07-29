import {IsString, MaxLength, MinLength} from "class-validator";

/**
 * POST /auth/change-password body (mirrors `ChangePasswordRequest`, spec §3.3). Both
 * fields are length-bounded; a malformed body is `400 ValidationError`. A well-formed
 * body with a wrong `currentPassword` is `401 InvalidCredentials` (verified in the
 * service, not here). The caller is always `req.user` — no user id is taken from the body.
 */
export class ChangePasswordRequestDto {
    @IsString()
    @MinLength(8)
    @MaxLength(128)
    currentPassword!: string;

    @IsString()
    @MinLength(8)
    @MaxLength(128)
    newPassword!: string;
}
