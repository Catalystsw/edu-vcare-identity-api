import type {ServiceTokenResult} from "../types";

/**
 * `POST /internal/auth/token` response (mirrors `ServiceTokenResponse`, spec §3.1). This
 * is the ONE documented exception to the success envelope: it is the raw OAuth2
 * client-credentials shape (top-level `access_token`/`token_type`/`expires_in`/`scope`),
 * NOT wrapped in `{ success, data }` — the contract wins (spec §9 note 1), so an
 * off-the-shelf client-credentials flow in Care can consume it directly.
 */
export class ServiceTokenResponseDto {
    access_token!: string;
    token_type!: string;
    expires_in!: number;
    scope!: string;

    static from(result: ServiceTokenResult): ServiceTokenResponseDto {
        const dto = new ServiceTokenResponseDto();
        dto.access_token = result.token;
        dto.token_type = "Bearer";
        dto.expires_in = result.expiresIn;
        dto.scope = result.scope;
        return dto;
    }
}
