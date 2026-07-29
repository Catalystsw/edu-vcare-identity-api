import type {Request, Response, NextFunction} from "express";
import {injectable, inject} from "tsyringe";
import {TOKENS} from "../../../lib/di/tokens";
import {validateBody} from "../../../lib/validation/validate";
import {sendSuccess} from "../../../lib/http/response";
import {UserResponseDto} from "../../auth/dto/user-response.dto";
import {EmailVerificationService} from "../service/email-verification.service";
import {VerifyEmailRequestDto} from "../dto/verify-email-request.dto";
import {ResendVerificationRequestDto} from "../dto/resend-verification-request.dto";

/**
 * EmailVerificationController — thin HTTP adapter (§5): validate → call service → map
 * to a response DTO → sendSuccess; errors go to `next(err)`. Arrow-function methods so
 * `this` survives Express routing. Never returns entities; never takes a user id from
 * client input — `verify` resolves the user from the token row, `resend` from the email.
 */
@injectable()
export class EmailVerificationController {
    constructor(
        @inject(TOKENS.EmailVerificationService)
        private readonly emailVerification: EmailVerificationService,
    ) {}

    verifyEmail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const dto = await validateBody(VerifyEmailRequestDto, req.body);
            const user = await this.emailVerification.verify(dto.token);
            sendSuccess(res, UserResponseDto.from(user), 200);
        } catch (err) {
            next(err);
        }
    };

    resendVerification = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const dto = await validateBody(ResendVerificationRequestDto, req.body);
            await this.emailVerification.resend(dto.email);
            // Always 200 with an identical body — no account enumeration (decision 5).
            sendSuccess(res, {message: "ok"}, 200);
        } catch (err) {
            next(err);
        }
    };
}
