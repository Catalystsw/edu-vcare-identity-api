import type {Request, Response, NextFunction} from "express";
import {injectable, inject} from "tsyringe";
import {TOKENS} from "../../../lib/di/tokens";
import {env} from "../../../lib/config/env";
import {sendSuccess} from "../../../lib/http/response";
import {parseIdParam} from "../../../lib/http/parse-id-param";
import {setAuthCookie} from "../../../lib/utils/cookie";
import {ACCESS_COOKIE} from "../../../lib/auth/authenticate";
import {toMs} from "../../../pkg/utils/time";
import {REFRESH_COOKIE} from "../cookies";
import {SessionService} from "../service/session.service";
import {SessionResponseDto} from "../dto/session-response.dto";

/** Max length of the stored device label (mirrors the auth controller). */
const DEVICE_INFO_MAX = 255;

/** Derive the session's device label from the User-Agent header (truncated, null if absent). */
function deviceInfoFrom(req: Request): string | null {
    const ua = req.get("user-agent");
    if (!ua) return null;
    return ua.slice(0, DEVICE_INFO_MAX);
}

/** Read the raw refresh token from the httpOnly cookie ("" when absent — rotate treats it as invalid). */
function refreshCookie(req: Request): string {
    const raw = req.cookies?.[REFRESH_COOKIE];
    return typeof raw === "string" ? raw : "";
}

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
            const result = await this.sessions.rotate(refreshCookie(req), deviceInfoFrom(req));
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
            const sessions = await this.sessions.listSessions(req.user!, targetId, refreshCookie(req));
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
