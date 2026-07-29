import type {Request, Response, NextFunction} from "express";
import {injectable, inject} from "tsyringe";
import {TOKENS} from "../../../lib/di/tokens";
import {validateBody} from "../../../lib/validation/validate";
import {ServiceTokenService} from "../service/service-token.service";
import {ServiceTokenRequestDto} from "../dto/service-token-request.dto";
import {ServiceTokenResponseDto} from "../dto/service-token-response.dto";

/**
 * InternalAuthController — the service-token exchange (spec §3.1). Thin HTTP adapter (§5):
 * validate → exchange → map to DTO → respond; errors go to `next(err)`. The response is
 * the RAW OAuth2 body (un-enveloped, spec §9 note 1) — deliberately NOT `sendSuccess`.
 */
@injectable()
export class InternalAuthController {
    constructor(
        @inject(TOKENS.ServiceTokenService) private readonly serviceToken: ServiceTokenService,
    ) {}

    issueToken = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const dto = await validateBody(ServiceTokenRequestDto, req.body);
            const result = this.serviceToken.exchange(dto);
            // Un-enveloped OAuth2 shape per the contract — the one documented exception to
            // the success envelope (spec §9 note 1); a token client consumes it directly.
            res.status(200).json(ServiceTokenResponseDto.from(result));
        } catch (err) {
            next(err);
        }
    };
}
