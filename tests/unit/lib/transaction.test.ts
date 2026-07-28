import type {Knex} from "knex";
import {withTransaction} from "../../../src/lib/knex/transaction";

describe("lib/knex/withTransaction", () => {
    let trx: {commit: jest.Mock; rollback: jest.Mock};
    let db: Knex;

    beforeEach(() => {
        trx = {
            commit: jest.fn().mockResolvedValue(undefined),
            rollback: jest.fn().mockResolvedValue(undefined),
        };
        db = {transaction: jest.fn().mockResolvedValue(trx)} as unknown as Knex;
    });

    it("opens a trx, runs the work with it, commits, and returns the work result", async () => {
        const work = jest.fn().mockResolvedValue("done");

        const result = await withTransaction(db, work);

        expect(db.transaction).toHaveBeenCalledTimes(1);
        expect(work).toHaveBeenCalledWith(trx);
        expect(trx.commit).toHaveBeenCalledTimes(1);
        expect(trx.rollback).not.toHaveBeenCalled();
        expect(result).toBe("done");
    });

    it("rolls back and rethrows when the work throws, never committing", async () => {
        const boom = new Error("work failed");
        const work = jest.fn().mockRejectedValue(boom);

        await expect(withTransaction(db, work)).rejects.toBe(boom);

        expect(trx.rollback).toHaveBeenCalledTimes(1);
        expect(trx.commit).not.toHaveBeenCalled();
    });
});
