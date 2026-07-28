import {Equals, IsNotEmpty, IsString} from "class-validator";

/**
 * `POST /internal/auth/token` body (mirrors `ServiceTokenRequest`, spec §3.1). Only the
 * client-credentials grant is supported (`@Equals` → any other `grant_type` is a 400).
 * `client_secret` is validated but NEVER logged (§8/§14). `validateBody` runs with
 * `forbidNonWhitelisted`, so any extra field is rejected 400.
 */
export class ServiceTokenRequestDto {
    @Equals("client_credentials")
    grant_type!: string;

    @IsString()
    @IsNotEmpty()
    client_id!: string;

    @IsString()
    @IsNotEmpty()
    client_secret!: string;
}
