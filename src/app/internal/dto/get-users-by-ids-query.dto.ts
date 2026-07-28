import {Matches} from "class-validator";

/**
 * `GET /internal/users?ids=` query (mirrors the contract's `ids` regex, spec §3.2). The
 * pattern accepts 1..100 comma-separated positive integers — the `{0,99}` repetitions cap
 * the count at 100 exactly. Anything non-numeric, empty, trailing-comma, or >100 → 400
 * ValidationError before the service/repo is ever entered.
 */
export class GetUsersByIdsQueryDto {
    @Matches(/^[0-9]+(,[0-9]+){0,99}$/, {
        message: "ids must be 1..100 comma-separated positive integers",
    })
    ids!: string;
}
