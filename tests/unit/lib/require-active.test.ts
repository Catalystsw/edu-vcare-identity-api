import type {Request, Response, NextFunction} from "express";
import {requireActive} from "../../../src/lib/auth/require-active";
import {UnauthenticatedError, ForbiddenError} from "../../../src/lib/auth/errors";

function run(user?: {userId: string; role: string; status: string}): jest.Mock {
    const req = {user} as unknown as Request;
    const res = {} as unknown as Response;
    const next = jest.fn() as unknown as NextFunction;
    requireActive(req, res, next);
    return next as unknown as jest.Mock;
}

describe("requireActive guard", () => {
    it.each(["active", "pending"])("lets a %s account through", (status) => {
        const next = run({userId: "1", role: "patient", status});
        expect(next).toHaveBeenCalledWith();
    });

    it.each(["suspended", "rejected"])("blocks a %s account with 403 Forbidden", (status) => {
        const next = run({userId: "1", role: "patient", status});
        expect(next).toHaveBeenCalledWith(ForbiddenError);
    });

    it("rejects an unauthenticated request (no req.user) with 401", () => {
        const next = run(undefined);
        expect(next).toHaveBeenCalledWith(UnauthenticatedError);
    });
});
