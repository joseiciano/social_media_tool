import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import jobsWorker from "../src/index";

const { HEARTBEAT_KV: _kv, ...withoutKv } = env;
const { DATABASE_URL: _db, ...withoutDb } = env;
const controller = { cron: "*/5 * * * *" } as ScheduledController;
const request = () =>
	new Request("https://x.test/") as Request<
		unknown,
		IncomingRequestCfProperties
	>;

afterEach(() => vi.restoreAllMocks());

describe("Jobs Worker configuration", () => {
	it("fetch throws an error naming a missing KV binding", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		await expect(
			jobsWorker.fetch?.(request(), withoutKv as Env),
		).rejects.toThrow(/HEARTBEAT_KV/);
		expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
			msg: "config_invalid",
			worker: "jobs",
			missing: ["HEARTBEAT_KV"],
		});
	});

	it("scheduled throws an error naming a missing secret without leaking values", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const run = jobsWorker.scheduled?.(controller, withoutDb as Env);
		await expect(run).rejects.toThrow(/DATABASE_URL/);
		await expect(run).rejects.not.toThrow(String(env.DATABASE_URL));
	});

	it("serves as before with a full env", async () => {
		const response = await jobsWorker.fetch?.(request(), env);
		expect(response?.status).toBe(404);
	});
});
