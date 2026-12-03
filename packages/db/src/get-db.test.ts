import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getDb, withStepDb } from "./get-db";

const config = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};

describe("getDb", () => {
	it("runs SELECT 1 through wsproxy", async () => {
		const rows = await withStepDb(config, async () => {
			const result = await getDb().query("SELECT 1 AS one");
			return result.rows;
		});
		expect(rows).toEqual([{ one: 1 }]);
	});

	it("returns the same pool inside one scope and ends it afterwards", async () => {
		let first: ReturnType<typeof getDb> | undefined;
		await withStepDb(config, async () => {
			first = getDb();
			expect(getDb()).toBe(first);
			expect(first.options.max).toBe(2);
			await first.query("SELECT 1");
		});
		expect(first?.ended).toBe(true);
	});

	it("throws outside a scope", () => {
		expect(() => getDb()).toThrow("outside a request or step scope");
	});
});
