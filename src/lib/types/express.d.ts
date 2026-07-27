import "express";

/** Shape of the authenticated user, derived from the verified access-token JWT. */
export interface AuthUser {
    userId: string;
    role: string;
    status: string;
}

/** Shape of an authenticated calling service, derived from a verified service token. */
export interface AuthService {
    clientId: string;
    scope: string[];
}

declare global {
    namespace Express {
        interface Request {
            correlationId?: string;
            user?: AuthUser;
            service?: AuthService;
        }
    }
}
