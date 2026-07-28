import jwt from "jsonwebtoken";
import {env} from "../config/env";
import {toMs} from "../../pkg/utils/time";
import type {AccessTokenClaims} from "./types";

/**
 * Mint the RS256 access-token JWT (§3.6). `sub` and `user_id` both carry the
 * internal id (decision #1); `role`/`status` let Care authorize locally. `iat`/`exp`
 * are set by jsonwebtoken from `expiresIn` (TTL from env, in whole seconds — never
 * inline ms math). Verified by lib/auth/authenticate.ts with the RS256 public key.
 */
export function signAccessToken(claims: AccessTokenClaims): string {
    return jwt.sign(
        {
            user_id: claims.userId,
            role: claims.role,
            status: claims.status,
        },
        env.jwt.accessPrivateKey,
        {
            algorithm: "RS256",
            subject: String(claims.userId),
            expiresIn: Math.floor(toMs(env.jwt.accessTtl) / 1000),
        },
    );
}
