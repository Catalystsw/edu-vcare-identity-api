import type {Request, Response, NextFunction} from "express";
import {injectable, inject} from "tsyringe";
import {TOKENS} from "../../../lib/di/tokens";
import {validateBody} from "../../../lib/validation/validate";
import {sendSuccess} from "../../../lib/http/response";
import {parseIdParam} from "../../../lib/http/parse-id-param";
import {UserResponseDto} from "../../auth/dto/user-response.dto";
import {StatusUpdateRequestDto} from "../../users/dto/status-update-request.dto";
import {InternalUsersService} from "../service/internal-users.service";
import {GetUsersByIdsQueryDto} from "../dto/get-users-by-ids-query.dto";

/**
 * InternalUsersController — batch-hydrate + status-change over the service-token surface
 * (spec §3.2/§3.3). Thin HTTP adapter (§5): validate → call service → map to
 * `UserResponseDto` → `sendSuccess`; errors go to `next(err)`.
 *
 * NEVER trusts a caller-supplied identity (§14): the status target is the path `:id`
 * ONLY — any `X-User-Id` header / `body.userId` is ignored, and `actor='care-service'` /
 * `source='internal'` are fixed server-side inside the service.
 */
@injectable()
export class InternalUsersController {
    constructor(
        @inject(TOKENS.InternalUsersService) private readonly internalUsers: InternalUsersService,
    ) {}

    getByIds = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const {ids} = await validateBody(GetUsersByIdsQueryDto, req.query);
            // Regex-validated; split → Number → de-duplicate (≤100, all positive ints).
            const idList = [...new Set(ids.split(",").map(Number))];
            const users = await this.internalUsers.hydrate(idList);
            sendSuccess(res, users.map(UserResponseDto.from), 200);
        } catch (err) {
            next(err);
        }
    };

    updateStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            // Target is the PATH id only — X-User-Id / body.userId are never consulted (§14).
            const targetId = parseIdParam(req.params.id);
            const dto = await validateBody(StatusUpdateRequestDto, req.body);
            const updated = await this.internalUsers.setStatus(targetId, dto.status, dto.reason ?? null);
            sendSuccess(res, UserResponseDto.from(updated), 200);
        } catch (err) {
            next(err);
        }
    };
}
