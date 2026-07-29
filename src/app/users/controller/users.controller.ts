import type {Request, Response, NextFunction} from "express";
import {injectable, inject} from "tsyringe";
import {TOKENS} from "../../../lib/di/tokens";
import {validateBody} from "../../../lib/validation/validate";
import {sendSuccess, sendPaginated} from "../../../lib/http/response";
import {parseIdParam} from "../../../lib/http/parse-id-param";
import {parsePaginationQuery} from "../../../lib/http/pagination/parse-query";
import {UserResponseDto} from "../../auth/dto/user-response.dto";
import {UserReaderService} from "../../auth/service/user-reader.service";
import {UsersService} from "../service/users.service";
import {UserStatusService} from "../service/user-status.service";
import {StatusUpdateRequestDto} from "../dto/status-update-request.dto";
import {GetUserByIdQueryDto} from "../dto/get-user-by-id-query.dto";
import {UserNotFoundError} from "../errors";

/** `created_at` is the only whitelisted sort key (spec §3.1); anything else falls back to it. */
const ALLOWED_SORT_BY = ["created_at"];

/**
 * UsersController — thin HTTP adapter (§5): validate/parse context → call service → map
 * to a response DTO → `sendPaginated`/`sendSuccess`; errors go to `next(err)`.
 * Arrow-function methods so `this` survives Express routing. Responses always go through
 * `UserResponseDto` (never the password hash). For the status change, `actor` is resolved
 * SERVER-SIDE — the admin's `public_id` looked up from the verified `req.user` (a
 * `restrictTo('admin')`-gated caller whose valid JWT guarantees a live row) — never from
 * the request body; `source` is hard-coded `'public'`.
 */
@injectable()
export class UsersController {
    constructor(
        @inject(TOKENS.UsersService) private readonly users: UsersService,
        @inject(TOKENS.UserStatusService) private readonly userStatus: UserStatusService,
        @inject(TOKENS.UserReaderService) private readonly userReader: UserReaderService,
    ) {}

    listUsers = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const params = parsePaginationQuery(req.query, ALLOWED_SORT_BY);
            const {data, meta} = await this.users.listUsers(params);
            sendPaginated(res, data.map(UserResponseDto.from), meta);
        } catch (err) {
            next(err);
        }
    };

    getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const targetId = parseIdParam(req.params.id);
            const user = await this.users.getById(req.user!, targetId);
            sendSuccess(res, UserResponseDto.from(user), 200);
        } catch (err) {
            next(err);
        }
    };

    /**
     * `GET /users/search?id=` — the query-string counterpart to `getById`'s `:id` param.
     * Same owner-or-admin authorization (`UsersService.getById`); the only difference is
     * where the id is read from (query vs. path). `validateBody` validates any
     * class-validator DTO regardless of source — it's reused here against `req.query`,
     * mirroring `InternalUsersController.getByIds`'s `GetUsersByIdsQueryDto` usage.
     */
    getByIdQuery = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const {id} = await validateBody(GetUserByIdQueryDto, req.query);
            const user = await this.users.getById(req.user!, Number(id));
            sendSuccess(res, UserResponseDto.from(user), 200);
        } catch (err) {
            next(err);
        }
    };

    updateStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const targetId = parseIdParam(req.params.id);
            const dto = await validateBody(StatusUpdateRequestDto, req.body);
            // Resolve the admin's public_id server-side for the audit `actor` (the JWT
            // carries only the internal id — spec §9 note 1). The route already guaranteed
            // an authenticated admin, so a null here means a concurrently-deleted account.
            const admin = await this.userReader.findActiveById(Number(req.user!.userId));
            if (!admin) {
                throw UserNotFoundError;
            }
            const updated = await this.userStatus.changeStatus(
                targetId,
                dto.status,
                dto.reason ?? null,
                admin.publicId,
                "public",
            );
            sendSuccess(res, UserResponseDto.from(updated), 200);
        } catch (err) {
            next(err);
        }
    };
}
