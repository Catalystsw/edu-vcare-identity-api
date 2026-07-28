import {IsOptional, IsString, IsUrl, MaxLength, MinLength, ValidateIf} from "class-validator";

/**
 * PATCH /auth/me body (mirrors `UpdateMeRequest`, §3.5). Only self-editable
 * profile fields are whitelisted; `role`/`status`/`email`/`emailVerifiedAt` are
 * NOT declared here, so `whitelist + forbidNonWhitelisted` in validateBody reject
 * them with 400. `phone`/`avatarUrl` are nullable. The empty-body (`minProperties:1`)
 * rule is enforced in the controller (400 ValidationError).
 */
export class UpdateMeRequestDto {
    @IsOptional()
    @IsString()
    @MinLength(2)
    @MaxLength(255)
    fullName?: string;

    @IsOptional()
    @ValidateIf((_o, v) => v !== null)
    @IsString()
    @MaxLength(32)
    phone?: string | null;

    @IsOptional()
    @ValidateIf((_o, v) => v !== null)
    @IsUrl()
    avatarUrl?: string | null;

    @IsOptional()
    @IsString()
    @MaxLength(64)
    timezone?: string;

    @IsOptional()
    @IsString()
    @MaxLength(16)
    locale?: string;
}
