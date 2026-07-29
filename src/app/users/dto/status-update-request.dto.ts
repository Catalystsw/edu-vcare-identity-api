import {IsEnum, IsOptional, IsString, MaxLength} from "class-validator";
import {Status} from "../../auth/enums";

/**
 * PATCH /users/:id/status body (mirrors `StatusUpdateRequest`, spec §3.3). `status` is
 * the target account status; `reason` is an optional audit note stored on the event row.
 * `actor`/`source` are NEVER read from the body — they are resolved server-side by the
 * controller/service. `validateBody` runs with `forbidNonWhitelisted`, so any forged
 * extra field (e.g. `actor`, `source`, `X-User-Id`) is rejected as a 400.
 */
export class StatusUpdateRequestDto {
    @IsEnum(Status)
    status!: Status;

    @IsOptional()
    @IsString()
    @MaxLength(500)
    reason?: string;
}
