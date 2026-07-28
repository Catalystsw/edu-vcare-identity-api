import {IsEmail, IsString, MaxLength, MinLength} from "class-validator";

/** POST /auth/login body (mirrors `LoginRequest`, §3.2). */
export class LoginRequestDto {
    @IsEmail()
    email!: string;

    @IsString()
    @MinLength(8)
    @MaxLength(128)
    password!: string;
}
