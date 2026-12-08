import { env } from "cloudflare:workers";
import { withStepDb } from "@app/db";
import { describe, expect, it } from "vitest";
import { handleDevDb } from "./dev-db";

const config = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};

describe("dev db route handler", () => {
	it("returns 404 when DEV_ROUTES is not 1", async () => {
		expect((await handleDevDb(undefined)).status).toBe(404);
		expect((await handleDevDb("0")).status).toBe(404);
	});

	it("queries Postgres when DEV_ROUTES is 1", async () => {
		const response = await withStepDb(config, () => handleDevDb("1"));
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ one: 1 });
	});
});
