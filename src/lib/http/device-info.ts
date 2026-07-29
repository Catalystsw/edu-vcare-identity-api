import type {Request} from "express";

/** Max length of the stored device label (spec decision #5). */
const DEVICE_INFO_MAX = 255;

/** Derive a session's device label from the User-Agent header (truncated, null if absent). */
export function deviceInfoFrom(req: Request): string | null {
    const ua = req.get("user-agent");
    if (!ua) return null;
    return ua.slice(0, DEVICE_INFO_MAX);
}
