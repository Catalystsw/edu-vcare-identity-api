/** DI tokens (§8). `Symbol.for()` so the same token resolves across modules. */
export const TOKENS = {
    Logger: Symbol.for("Logger"),
    Db: Symbol.for("Db"),
    Redis: Symbol.for("Redis"),
    Cache: Symbol.for("Cache"),

    // auth module (+ minimal issuance/read/write/hash seams it depends on)
    AuthService: Symbol.for("AuthService"),
    AuthController: Symbol.for("AuthController"),
    UserReaderService: Symbol.for("UserReaderService"),
    UserWriterService: Symbol.for("UserWriterService"),
    PasswordService: Symbol.for("PasswordService"),

    // password-management module
    PasswordManagementService: Symbol.for("PasswordManagementService"),
    PasswordManagementController: Symbol.for("PasswordManagementController"),

    // email-verification module
    EmailVerificationService: Symbol.for("EmailVerificationService"),
    EmailVerificationController: Symbol.for("EmailVerificationController"),

    // sessions module
    SessionService: Symbol.for("SessionService"),
    SessionsController: Symbol.for("SessionsController"),

    // users module
    UserStatusService: Symbol.for("UserStatusService"),
    UsersService: Symbol.for("UsersService"),
    UsersController: Symbol.for("UsersController"),

    // internal module (service-to-service surface — module 6)
    ServiceTokenService: Symbol.for("ServiceTokenService"),
    InternalUsersService: Symbol.for("InternalUsersService"),
    InternalAuthController: Symbol.for("InternalAuthController"),
    InternalUsersController: Symbol.for("InternalUsersController"),
} as const;
