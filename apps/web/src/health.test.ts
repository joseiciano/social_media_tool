import { env } from "cloudflare:workers";
import { withStepDb } from "@app/db";
import { HEARTBEAT_KEY, writeHeartbeat } from "@app/jobs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HealthBody, handleHealth } from "./health";

const NOW = new Date("2026-06-01T12:00:00.000Z");
const minutesAgo = (minutes: number) =>
	new Date(NOW.getTime() - minutes * 60_000);
const shallow = new URL("https://app.test/health");
const deep = new URL("https://app.test/health?deep=1");
const kv = env.HEARTBEAT_KV;

beforeEach(async () => {
	await kv.delete(HEARTBEAT_KEY);
});
afterEach(() => vi.restoreAllMocks());

async function body(response: Response) {
	return HealthBody.parse(await response.json());
}

describe("GET /health", () => {
	it("returns 200 for a fresh heartbeat and 200 at exactly 15 minutes", async () => {
		await writeHeartbeat(kv, minutesAgo(1));
		const fresh = await handleHealth(shallow, kv, NOW);
		expect(fresh.status).toBe(200);
		expect(await body(fresh)).toMatchObject({
			status: "ok",
			jobs: "up",
			heartbeat: { at: minutesAgo(1).toISOString(), ageSeconds: 60 },
		});
		await writeHeartbeat(kv, minutesAgo(15));
		expect((await handleHealth(shallow, kv, NOW)).status).toBe(200);
	});

	it("returns 503 with jobs down for an old heartbeat", async () => {
		await writeHeartbeat(kv, new Date(minutesAgo(15).getTime() - 1000));
		const response = await handleHealth(shallow, kv, NOW);
		expect(response.status).toBe(503);
		expect(await body(response)).toMatchObject({
			status: "down",
			jobs: "down",
		});
	});

	it("returns 503 with a null heartbeat when none exists or the value is malformed", async () => {
		const missing = await handleHealth(shallow, kv, NOW);
		expect(missing.status).toBe(503);
		expect(await body(missing)).toMatchObject({
			jobs: "down",
			heartbeat: { at: null, ageSeconds: null },
		});
		await kv.put(HEARTBEAT_KEY, "not a date");
		expect((await handleHealth(shallow, kv, NOW)).status).toBe(503);
	});

	it("issues no Postgres query: no db scope is used and no database field appears", async () => {
		await writeHeartbeat(kv, NOW);
		const response = await handleHealth(shallow, kv, NOW);
		expect(response.status).toBe(200);
		expect((await body(response)).database).toBeUndefined();
		const unusable = {
			connectionString: "postgres://nobody:nope@unreachable.invalid:1/none",
			wsProxy: env.DB_WS_PROXY,
		};
		const inScope = await withStepDb(unusable, () =>
			handleHealth(shallow, kv, NOW),
		);
		expect(inScope.status).toBe(200);
	});
});

describe("GET /health?deep=1", () => {
	const config = {
		connectionString: env.DATABASE_URL,
		wsProxy: env.DB_WS_PROXY,
	};

	it("runs SELECT 1 and reports the database up", async () => {
		await writeHeartbeat(kv, NOW);
		const response = await withStepDb(config, () =>
			handleHealth(deep, kv, NOW),
		);
		expect(response.status).toBe(200);
		expect(await body(response)).toMatchObject({
			status: "ok",
			database: "up",
		});
	});

	it("returns 503 when the query fails and logs the error", async () => {
		const error = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		await writeHeartbeat(kv, NOW);
		const unusable = {
			...config,
			connectionString: "postgres://nobody:nope@unreachable.invalid:1/none",
		};
		const response = await withStepDb(unusable, () =>
			handleHealth(deep, kv, NOW),
		);
		expect(response.status).toBe(503);
		expect(await body(response)).toMatchObject({
			status: "down",
			jobs: "up",
			database: "down",
		});
		expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toMatchObject({
			msg: "health_db_failed",
		});
	});

	it("returns 503 when the database is up but the heartbeat is missing", async () => {
		const response = await withStepDb(config, () =>
			handleHealth(deep, kv, NOW),
		);
		expect(response.status).toBe(503);
		expect(await body(response)).toMatchObject({
			jobs: "down",
			database: "up",
		});
	});
});
