import {IsEmail, IsEnum, IsOptional, IsString, MaxLength, MinLength} from "class-validator";
import {RegisterableRole} from "../enums";

/**
 * POST /auth/register body (mirrors `RegisterRequest`, §3.1). `role` admits only
 * patient|doctor (decision #3) — `admin` fails with 400 ValidationError.
 */
export class RegisterRequestDto {
    @IsEmail()
    email!: string;

    @IsString()
    @MinLength(8)
    @MaxLength(128)
    password!: string;

    @IsString()
    @MinLength(2)
    @MaxLength(255)
    fullName!: string;

    @IsOptional()
    @IsString()
    @MaxLength(32)
    phone?: string;

    @IsEnum(RegisterableRole)
    role!: RegisterableRole;

    @IsString()
    @MaxLength(64)
    timezone!: string;

    @IsString()
    @MaxLength(16)
    locale!: string;
}
