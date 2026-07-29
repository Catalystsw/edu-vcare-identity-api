import type {Request, Response, NextFunction} from "express";
import {injectable, inject} from "tsyringe";
import {TOKENS} from "../../../lib/di/tokens";
import {env} from "../../../lib/config/env";
import {AppError} from "../../../lib/error/AppError";
import {validateBody} from "../../../lib/validation/validate";
import {sendSuccess} from "../../../lib/http/response";
import {setAuthCookie, clearAuthCookie, getCookie} from "../../../lib/utils/cookie";
import {ACCESS_COOKIE} from "../../../lib/auth/authenticate";
import {deviceInfoFrom} from "../../../lib/http/device-info";
import {toMs} from "../../../pkg/utils/time";
import {REFRESH_COOKIE} from "../../sessions/cookies";
import {AuthService} from "../service/auth.service";
import {RegisterRequestDto} from "../dto/register-request.dto";
import {LoginRequestDto} from "../dto/login-request.dto";
import {UpdateMeRequestDto} from "../dto/update-me-request.dto";
import {UserResponseDto} from "../dto/user-response.dto";

/**
 * AuthController — thin HTTP adapter (§5): validate → call service → map to a
 * response DTO → sendSuccess; errors go to `next(err)`. Arrow-function methods so
 * `this` survives Express's routing. Never returns entities and never sets the
 * subject from client input — `/auth/me` resolves it from the verified `req.user`.
 */
@injectable()
export class AuthController {
    constructor(@inject(TOKENS.AuthService) private readonly authService: AuthService) {}

    register = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const dto = await validateBody(RegisterRequestDto, req.body);
            const user = await this.authService.register(dto);
            sendSuccess(res, UserResponseDto.from(user), 201);
        } catch (err) {
            next(err);
        }
    };

    login = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const dto = await validateBody(LoginRequestDto, req.body);
            const result = await this.authService.login(dto, deviceInfoFrom(req));
            setAuthCookie(res, ACCESS_COOKIE, result.accessToken, toMs(env.jwt.accessTtl));
            setAuthCookie(res, REFRESH_COOKIE, result.refresh.rawToken, toMs(`${env.jwt.refreshTtlDays}d`));
            sendSuccess(res, UserResponseDto.from(result.user), 200);
        } catch (err) {
            next(err);
        }
    };

    logout = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            await this.authService.logout(getCookie(req, REFRESH_COOKIE));
            clearAuthCookie(res, ACCESS_COOKIE);
            clearAuthCookie(res, REFRESH_COOKIE);
            sendSuccess(res, {message: "ok"}, 200);
        } catch (err) {
            next(err);
        }
    };

    getMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const user = await this.authService.getMe(Number(req.user!.userId));
            sendSuccess(res, UserResponseDto.from(user), 200);
        } catch (err) {
            next(err);
        }
    };

    updateMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const dto = await validateBody(UpdateMeRequestDto, req.body);
            if (Object.keys(dto).length === 0) {
                throw new AppError("At least one field is required", 400, "ValidationError");
            }
            const user = await this.authService.updateMe(Number(req.user!.userId), dto);
            sendSuccess(res, UserResponseDto.from(user), 200);
        } catch (err) {
            next(err);
        }
    };
}
