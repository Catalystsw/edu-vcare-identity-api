import type {Response} from "express";
import {sendSuccess, sendPaginated} from "../../../src/lib/http/response";

function mockRes(): Response & {_status: number; _json: unknown} {
    const res = {
        _status: 0,
        _json: undefined as unknown,
        status(code: number) {
            this._status = code;
            return this;
        },
        json(body: unknown) {
            this._json = body;
            return this;
        },
    };
    return res as unknown as Response & {_status: number; _json: unknown};
}

describe("lib/http/response", () => {
    it("sendSuccess wraps data in the success envelope", () => {
        const res = mockRes();
        sendSuccess(res, {id: 1});
        expect(res._status).toBe(200);
        expect(res._json).toEqual({success: true, data: {id: 1}});
    });

    it("sendSuccess includes meta and honours a custom status", () => {
        const res = mockRes();
        sendSuccess(res, {id: 1}, 201, {trace: "x"});
        expect(res._status).toBe(201);
        expect(res._json).toEqual({success: true, data: {id: 1}, meta: {trace: "x"}});
    });

    it("sendPaginated returns data + pagination meta", () => {
        const res = mockRes();
        const meta = {nextCursor: "abc", hasMore: true, count: 2};
        sendPaginated(res, [{id: 1}, {id: 2}], meta);
        expect(res._status).toBe(200);
        expect(res._json).toEqual({success: true, data: [{id: 1}, {id: 2}], meta});
    });
});
