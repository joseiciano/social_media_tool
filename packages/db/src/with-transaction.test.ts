import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getDb, withStepDb } from "./get-db";
import { withTransaction } from "./with-transaction";

const config = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};

async function inTable<T>(fn: () => Promise<T>): Promise<T> {
	return withStepDb(config, async () => {
		await getDb().query("DROP TABLE IF EXISTS tx_probe");
		await getDb().query("CREATE TABLE tx_probe (n integer NOT NULL)");
		try {
			return await fn();
		} finally {
			await getDb().query("DROP TABLE tx_probe");
		}
	});
}

describe("withTransaction", () => {
	it("commits every statement and returns the callback result", async () => {
		const count = await inTable(async () => {
			const result = await withTransaction(async (tx) => {
				await tx.query("INSERT INTO tx_probe (n) VALUES ($1)", [1]);
				await tx.query("INSERT INTO tx_probe (n) VALUES ($1)", [2]);
				return "done";
			});
			expect(result).toBe("done");
			const rows = await getDb().query("SELECT n FROM tx_probe ORDER BY n");
			return rows.rows;
		});
		expect(count).toEqual([{ n: 1 }, { n: 2 }]);
	});

	it("rolls back every statement when the callback throws", async () => {
		const rows = await inTable(async () => {
			await expect(
				withTransaction(async (tx) => {
					await tx.query("INSERT INTO tx_probe (n) VALUES ($1)", [1]);
					await tx.query("INSERT INTO tx_probe (n) VALUES ($1)", [2]);
					throw new Error("boom");
				}),
			).rejects.toThrow("boom");
			return (await getDb().query("SELECT n FROM tx_probe")).rows;
		});
		expect(rows).toEqual([]);
	});

	it("rolls back when a statement fails", async () => {
		const rows = await inTable(async () => {
			await expect(
				withTransaction(async (tx) => {
					await tx.query("INSERT INTO tx_probe (n) VALUES ($1)", [1]);
					await tx.query("INSERT INTO tx_probe (n) VALUES ($1)", [null]);
				}),
			).rejects.toThrow();
			return (await getDb().query("SELECT n FROM tx_probe")).rows;
		});
		expect(rows).toEqual([]);
	});
});

describe("withTransaction failures", () => {
	it("rethrows a failing COMMIT and leaves the pool usable", async () => {
		await withStepDb(config, async () => {
			await getDb().query("DROP TABLE IF EXISTS tx_deferred");
			await getDb().query(
				"CREATE TABLE tx_deferred (n integer CONSTRAINT tx_deferred_unique UNIQUE DEFERRABLE INITIALLY DEFERRED)",
			);
			try {
				await expect(
					withTransaction(async (tx) => {
						await tx.query("INSERT INTO tx_deferred (n) VALUES ($1)", [1]);
						await tx.query("INSERT INTO tx_deferred (n) VALUES ($1)", [1]);
					}),
				).rejects.toThrow("tx_deferred_unique");
				const rows = await getDb().query("SELECT n FROM tx_deferred");
				expect(rows.rows).toEqual([]);
				expect((await getDb().query("SELECT 1 AS one")).rows).toEqual([
					{ one: 1 },
				]);
			} finally {
				await getDb().query("DROP TABLE tx_deferred");
			}
		});
	});

	it("hands the callback a narrow tx without release or end", async () => {
		await withStepDb(config, async () => {
			await withTransaction(async (tx) => {
				expect(Object.keys(tx)).toEqual(["query"]);
			});
		});
	});
});
