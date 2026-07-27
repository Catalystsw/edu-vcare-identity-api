import {Router} from "express";
import {healthRoutes} from "./app/health/health.routes";

/**
 * Root API router, mounted at `/api` by app.ts. Module routers
 * (auth, users, sessions, internal) are added here as they are built.
 */
export const routes = Router();

routes.use("/", healthRoutes);
