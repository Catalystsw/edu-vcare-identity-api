import request from "supertest";
import {createApp} from "../../src/app";
import {db} from "../../src/lib/knex/knex";
import {redis} from "../../src/lib/redis/redis";

// Integration: real app + real Postgres + Redis (§12). Requires the stack up
// (docker compose up postgres redis) and .env.test pointing at it.
describe("GET /api/health (integration)", () => {
    const app = createApp();

    beforeAll(async () => {
        if (redis.status === "wait") await redis.connect();
    });

    afterAll(async () => {
        await Promise.allSettled([db.destroy(), redis.quit()]);
    });

    it("returns 200 ok when DB and Redis are reachable", async () => {
        const res = await request(app).get("/api/health");
        expect(res.status).toBe(200);
        expect(res.body.status).toBe("ok");
        expect(res.body.dependencies).toEqual({postgres: "up", redis: "up"});
    });
});
