import "reflect-metadata";
import {container} from "tsyringe";
import {TOKENS} from "./tokens";
import {logger} from "../logger/logger";
import {db} from "../knex/knex";
import {redis} from "../redis/redis";
import {RedisCache} from "../../pkg/cache/redis";

/**
 * Register shared infrastructure singletons. Called once at boot (server.ts).
 * Module services (@injectable) are registered by their own module setup as
 * they are added; this wires only the cross-cutting infra.
 */
export function registerContainer(): void {
    container.register(TOKENS.Logger, {useValue: logger});
    container.register(TOKENS.Db, {useValue: db});
    container.register(TOKENS.Redis, {useValue: redis});
    container.register(TOKENS.Cache, {useValue: new RedisCache(redis)});
}

export {container};
