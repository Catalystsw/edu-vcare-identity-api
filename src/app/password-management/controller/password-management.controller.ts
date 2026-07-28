import type {Request, Response, NextFunction} from "express";
import {injectable, inject} from "tsyringe";
import {TOKENS} from "../../../lib/di/tokens";
import {validateBody} from "../../../lib/validation/validate";
import {sendSuccess} from "../../../lib/http/response";
import {REFRESH_COOKIE} from "../../sessions/cookies";
import {PasswordManagementService} from "../service/password-management.service";
import {ForgotPasswordRequestDto} from "../dto/forgot-password-request.dto";
import {ResetPasswordRequestDto} from "../dto/reset-password-request.dto";
import {ChangePasswordRequestDto} from "../dto/change-password-request.dto";

/**
 * PasswordManagementController — thin HTTP adapter (§5): validate → call service →
 * sendSuccess; errors go to `next(err)`. Arrow-function methods so `this` survives Express
 * routing. Every response is the secret-free `{message:"ok"}`. Never takes a user id from
 * client input — `forgot`/`reset` resolve the account from the email/token, `change` from
 * the verified `req.user`; the caller's refresh cookie is read server-side to keep the
 * acting session alive on change.
 */
@injectable()
export class PasswordManagementController {
    constructor(
        @inject(TOKENS.PasswordManagementService)
        private readonly passwordManagement: PasswordManagementService,
    ) {}

    forgotPassword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const dto = await validateBody(ForgotPasswordRequestDto, req.body);
            await this.passwordManagement.forgot(dto.email);
            // Always 200 with an identical body — no account enumeration (decision 6).
            sendSuccess(res, {message: "ok"}, 200);
        } catch (err) {
            next(err);
        }
    };

    resetPassword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const dto = await validateBody(ResetPasswordRequestDto, req.body);
            await this.passwordManagement.reset(dto.token, dto.password);
            sendSuccess(res, {message: "ok"}, 200);
        } catch (err) {
            next(err);
        }
    };

    changePassword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const dto = await validateBody(ChangePasswordRequestDto, req.body);
            const raw = req.cookies?.[REFRESH_COOKIE];
            await this.passwordManagement.change(
                Number(req.user!.userId),
                dto.currentPassword,
                dto.newPassword,
                typeof raw === "string" ? raw : "",
            );
            sendSuccess(res, {message: "ok"}, 200);
        } catch (err) {
            next(err);
        }
    };
}
