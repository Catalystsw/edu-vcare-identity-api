import "reflect-metadata";
import {container} from "tsyringe";
import {TOKENS} from "./tokens";
import {logger} from "../logger/logger";
import {db} from "../knex/knex";
import {redis} from "../redis/redis";
import {RedisCache} from "../../pkg/cache/redis";
import {AuthService} from "../../app/auth/service/auth.service";
import {AuthController} from "../../app/auth/controller/auth.controller";
import {UserReaderService} from "../../app/auth/service/user-reader.service";
import {UserWriterService} from "../../app/auth/service/user-writer.service";
import {PasswordService} from "../../app/auth/service/password.service";
import {SessionService} from "../../app/sessions/service/session.service";
import {SessionsController} from "../../app/sessions/controller/sessions.controller";
import {UserStatusService} from "../../app/users/service/user-status.service";
import {UsersService} from "../../app/users/service/users.service";
import {UsersController} from "../../app/users/controller/users.controller";
import {EmailVerificationService} from "../../app/email-verification/service/email-verification.service";
import {EmailVerificationController} from "../../app/email-verification/controller/email-verification.controller";
import {PasswordManagementService} from "../../app/password-management/service/password-management.service";
import {PasswordManagementController} from "../../app/password-management/controller/password-management.controller";
import {ServiceTokenService} from "../../app/internal/service/service-token.service";
import {InternalUsersService} from "../../app/internal/service/internal-users.service";
import {InternalAuthController} from "../../app/internal/controller/internal-auth.controller";
import {InternalUsersController} from "../../app/internal/controller/internal-users.controller";

/**
 * Register shared infrastructure singletons plus module services/controllers.
 * Called once at boot (server.ts) and by the integration test harness before the
 * first request. Routers resolve their controller lazily (per request) so this
 * has always run by the time a handler executes. Services are singletons.
 */
export function registerContainer(): void {
    container.register(TOKENS.Logger, {useValue: logger});
    container.register(TOKENS.Db, {useValue: db});
    container.register(TOKENS.Redis, {useValue: redis});
    container.register(TOKENS.Cache, {useValue: new RedisCache(redis)});

    // auth module (+ the minimal issuance/read/write/hash seams it depends on).
    container.registerSingleton(TOKENS.UserReaderService, UserReaderService);
    container.registerSingleton(TOKENS.UserWriterService, UserWriterService);
    container.registerSingleton(TOKENS.PasswordService, PasswordService);
    container.registerSingleton(TOKENS.AuthService, AuthService);
    container.registerSingleton(TOKENS.AuthController, AuthController);

    // password-management module.
    container.registerSingleton(TOKENS.PasswordManagementService, PasswordManagementService);
    container.registerSingleton(TOKENS.PasswordManagementController, PasswordManagementController);

    // email-verification module.
    container.registerSingleton(TOKENS.EmailVerificationService, EmailVerificationService);
    container.registerSingleton(TOKENS.EmailVerificationController, EmailVerificationController);

    // sessions module.
    container.registerSingleton(TOKENS.SessionService, SessionService);
    container.registerSingleton(TOKENS.SessionsController, SessionsController);

    // users module (admin surface + the shared status-transition seam reused by module 6).
    container.registerSingleton(TOKENS.UserStatusService, UserStatusService);
    container.registerSingleton(TOKENS.UsersService, UsersService);
    container.registerSingleton(TOKENS.UsersController, UsersController);

    // internal module (service-to-service surface — token exchange + batch hydrate +
    // status change; InternalUsersService delegates writes to UserStatusService).
    container.registerSingleton(TOKENS.ServiceTokenService, ServiceTokenService);
    container.registerSingleton(TOKENS.InternalUsersService, InternalUsersService);
    container.registerSingleton(TOKENS.InternalAuthController, InternalAuthController);
    container.registerSingleton(TOKENS.InternalUsersController, InternalUsersController);
}

export {container};
