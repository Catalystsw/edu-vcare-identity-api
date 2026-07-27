import type {Request, Response, NextFunction} from "express";
import {v4 as uuidv4} from "uuid";

/**
 * Assigns a correlation id per request: honours an inbound `x-correlation-id`
 * header if present, otherwise mints a uuid. Echoes it back on `X-CorrelationId`
 * so it can be traced across services (§8).
 */
export function correlationId(req: Request, res: Response, next: NextFunction): void {
    const inbound = req.header("x-correlation-id");
    const id = inbound && inbound.trim().length > 0 ? inbound.trim() : uuidv4();
    req.correlationId = id;
    res.setHeader("X-CorrelationId", id);
    next();
}
