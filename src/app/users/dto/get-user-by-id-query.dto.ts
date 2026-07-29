import {Matches} from "class-validator";

/**
 * `GET /users/search?id=` query — the query-string counterpart to `GET /users/:id`
 * (spec §4.2, owner-or-admin). `id` mirrors the contracts' `integer, minimum 1` id type
 * as a numeric string; a non-numeric / empty value is a 400 ValidationError BEFORE the
 * service/repo is ever entered (mirrors `GetUsersByIdsQueryDto`'s pattern-based approach).
 */
export class GetUserByIdQueryDto {
    @Matches(/^[1-9][0-9]*$/, {
        message: "id must be a string representing a positive integer",
    })
    id!: string;
}
