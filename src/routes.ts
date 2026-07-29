import {Router} from "express";
import {healthRoutes} from "./app/health/health.routes";
import {authRoutes} from "./app/auth/routes";
import {emailVerificationRoutes} from "./app/email-verification/routes";
import {passwordManagementRoutes} from "./app/password-management/routes";
import {sessionRoutes} from "./app/sessions/routes";
import {usersRoutes} from "./app/users/routes";
import {internalRoutes} from "./app/internal/routes";

/**
 * Root API router, mounted at `/api` by app.ts. Module routers
 * (auth, email-verification, sessions, users, internal) are added here as they are built.
 */
export const routes = Router();

routes.use("/", healthRoutes);
routes.use("/auth", authRoutes);
// email-verification adds /auth/verify-email and /auth/resend-verification.
routes.use("/auth", emailVerificationRoutes);
// password-management adds /auth/forgot-password, /auth/reset-password, /auth/change-password.
routes.use("/auth", passwordManagementRoutes);
// sessions declares full sub-paths (/auth/refresh, /users/:id/sessions) so it mounts at "/".
routes.use("/", sessionRoutes);
// users declares full sub-paths (/users, /users/:id, /users/:id/status) so it mounts at "/".
routes.use("/", usersRoutes);
// internal is the network-isolated service-to-service surface (module 6).
routes.use("/internal", internalRoutes);
