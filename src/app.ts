import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import {env} from "./lib/config/env";
import {correlationId} from "./lib/correlation/correlationId";
import {errorHandler} from "./lib/error/errorHandler";
import {routes} from "./routes";

/**
 * Builds the Express app: security headers, CORS, cookie + JSON parsing,
 * correlation id, the API routes, and the terminal error handler (LAST).
 * Exported without listening so tests (supertest) can import it directly.
 */
export function createApp(): express.Express {
    const app = express();

    // Behind the ALB (one hop), so trust exactly one proxy: `req.ip` and `X-Forwarded-For`
    // then resolve to the REAL client, not the load balancer — the value the login /
    // registration / password-reset rate limiters key on. A fixed hop count (not `true`)
    // avoids trusting an arbitrary spoofed `X-Forwarded-For` chain.
    app.set("trust proxy", 1);

    app.use(helmet());
    app.use(
        cors({
            origin: env.cors.origins,
            credentials: true,
        }),
    );
    app.use(express.json());
    app.use(cookieParser());
    app.use(correlationId);

    app.use("/api", routes);

    // Terminal error middleware — must be registered after all routes.
    app.use(errorHandler);

    return app;
}
