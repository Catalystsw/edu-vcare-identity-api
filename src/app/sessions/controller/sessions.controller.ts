import type {Request, Response, NextFunction} from "express";
import {injectable, inject} from "tsyringe";
import {TOKENS} from "../../../lib/di/tokens";
import {env} from "../../../lib/config/env";
import {sendSuccess} from "../../../lib/http/response";
import {parseIdParam} from "../../../lib/http/parse-id-param";
import {setAuthCookie, getCookie} from "../../../lib/utils/cookie";
import {ACCESS_COOKIE} from "../../../lib/auth/authenticate";
import {deviceInfoFrom} from "../../../lib/http/device-info";
import {toMs} from "../../../pkg/utils/time";
import {REFRESH_COOKIE} from "../cookies";
import {SessionService} from "../service/session.service";
import {SessionResponseDto} from "../dto/session-response.dto";

/**
 * SessionsController — thin HTTP adapter (§5): validate context → call service → map
 * to a response DTO → sendSuccess; errors go to `next(err)`. Arrow-function methods so
 * `this` survives Express routing. `refresh` rotates off the REFRESH cookie (no access
 * guard) and re-issues both cookies; the list/revoke methods run behind `authenticate`
 * and delegate owner-or-admin authz to the service (never trusting client input).
 */
@injectable()
export class SessionsController {
    constructor(@inject(TOKENS.SessionService) private readonly sessions: SessionService) {}

    refresh = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const result = await this.sessions.rotate(getCookie(req, REFRESH_COOKIE), deviceInfoFrom(req));
            setAuthCookie(res, ACCESS_COOKIE, result.accessToken, toMs(env.jwt.accessTtl));
            setAuthCookie(res, REFRESH_COOKIE, result.refresh.rawToken, toMs(`${env.jwt.refreshTtlDays}d`));
            sendSuccess(res, {message: "ok"}, 200);
        } catch (err) {
            next(err);
        }
    };

    listSessions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const targetId = parseIdParam(req.params.id);
            const sessions = await this.sessions.listSessions(req.user!, targetId, getCookie(req, REFRESH_COOKIE));
            sendSuccess(res, sessions.map(SessionResponseDto.from), 200);
        } catch (err) {
            next(err);
        }
    };

    revokeSessions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const targetId = parseIdParam(req.params.id);
            await this.sessions.revokeSessions(req.user!, targetId);
            sendSuccess(res, {message: "ok"}, 200);
        } catch (err) {
            next(err);
        }
    };
}
