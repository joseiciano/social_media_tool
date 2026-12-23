import { env, exports } from "cloudflare:workers";
import { readHeartbeat } from "@app/jobs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DevTimers, runDevTimer } from "../src/dev-timers";
import jobsWorker from "../src/index";
import {
	dispatchCron,
	heartbeatTimer,
	metricsSweepTimer,
	runTimerByName,
	type Timer,
	timers,
} from "../src/timers";
import wranglerConfig from "../wrangler.jsonc?raw";

type Scheduler = {
	scheduled(event: { cron: string; scheduledTime: number }): Promise<unknown>;
};

const unusableDb = {
	...env,
	DATABASE_URL: "postgres://nobody:nope@unreachable.invalid:1/none",
};

afterEach(() => vi.restoreAllMocks());

function recorder(name: string, cron: string, calls: string[]): Timer {
	return {
		name,
		cron,
		run: async () => {
			calls.push(name);
		},
	};
}

describe("timer registry", () => {
	it("dispatches a cron expression to every handler registered for it", async () => {
		const calls: string[] = [];
		const registry = [
			recorder("a", "*/5 * * * *", calls),
			recorder("b", "0 * * * *", calls),
			recorder("c", "*/5 * * * *", calls),
		];
		expect(await dispatchCron("*/5 * * * *", env, registry)).toBe(2);
		expect(calls.sort()).toEqual(["a", "c"]);
	});

	it("runs nothing for an unregistered cron expression", async () => {
		const calls: string[] = [];
		expect(
			await dispatchCron("1 1 1 1 1", env, [recorder("a", "* * * * *", calls)]),
		).toBe(0);
		expect(calls).toEqual([]);
	});

	it("logs a failing timer as one JSON error line and rethrows", async () => {
		const error = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		const failing: Timer = {
			name: "bad",
			cron: "* * * * *",
			run: async () => {
				throw new Error("nope");
			},
		};
		await expect(dispatchCron("* * * * *", env, [failing])).rejects.toThrow(
			"nope",
		);
		expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toMatchObject({
			level: "error",
			msg: "timer_failed",
			timer: "bad",
			entryPoint: "scheduler",
			error: "nope",
		});
	});

	it("runs a timer by name and reports unknown names", async () => {
		const calls: string[] = [];
		const registry = [recorder("a", "* * * * *", calls)];
		expect(await runTimerByName("a", env, registry)).toBe(true);
		expect(await runTimerByName("missing", env, registry)).toBe(false);
		expect(calls).toEqual(["a"]);
	});

	it("the Jobs Worker scheduled handler dispatches the heartbeat cron", async () => {
		await env.HEARTBEAT_KV.delete("heartbeat:last");
		await (exports.default as unknown as Scheduler).scheduled({
			cron: heartbeatTimer.cron,
			scheduledTime: Date.now(),
		});
		expect(await readHeartbeat(env.HEARTBEAT_KV)).toBeInstanceOf(Date);
	}, 30_000);
});

describe("heartbeat timer", () => {
	it("writes the time to KV and needs no Postgres", async () => {
		await env.HEARTBEAT_KV.delete("heartbeat:last");
		const now = new Date("2026-01-02T03:04:05.000Z");
		await heartbeatTimer.run(unusableDb, now);
		expect(await readHeartbeat(env.HEARTBEAT_KV)).toEqual(now);
	});

	it("runs through the registry with an unusable DATABASE_URL", async () => {
		expect(await dispatchCron(heartbeatTimer.cron, unusableDb)).toBe(1);
	});
});

describe("DevTimers", () => {
	it("refuses unless DEV_ROUTES is 1", async () => {
		await env.HEARTBEAT_KV.delete("heartbeat:last");
		await expect(
			runDevTimer("heartbeat", { ...env, DEV_ROUTES: "0" }),
		).rejects.toThrow("dev_timers_disabled");
		const noFlag = { ...env, DEV_ROUTES: undefined } as unknown as Env;
		await expect(
			new DevTimers({} as ExecutionContext, noFlag).run("heartbeat"),
		).rejects.toThrow("dev_timers_disabled");
		expect(await readHeartbeat(env.HEARTBEAT_KV)).toBeNull();
	});

	it("runs the heartbeat when DEV_ROUTES is 1 and reports unknown timers", async () => {
		const dev = { ...env, DEV_ROUTES: "1" };
		expect(
			await new DevTimers({} as ExecutionContext, dev).run("heartbeat"),
		).toEqual({
			ran: true,
		});
		expect(await readHeartbeat(env.HEARTBEAT_KV)).toBeInstanceOf(Date);
		expect(await runDevTimer("nope", dev)).toEqual({ ran: false });
	});
});

describe("metrics-sweep timer", () => {
	it("is registered under the hourly cron at minute 7 and in the Wrangler triggers", () => {
		expect(metricsSweepTimer).toMatchObject({
			name: "metrics-sweep",
			cron: "7 * * * *",
		});
		expect(timers).toContain(metricsSweepTimer);
		for (const timer of timers) {
			expect(wranglerConfig).toContain(`"${timer.cron}"`);
		}
	});

	it("the scheduled handler dispatches the cron to the sweep, which needs Postgres", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		await expect(
			jobsWorker.scheduled?.(
				{ cron: "7 * * * *" } as ScheduledController,
				unusableDb,
			),
		).rejects.toThrow();
	}, 30_000);

	it("runs by name through the dev route", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		await expect(
			runDevTimer("metrics-sweep", { ...unusableDb, DEV_ROUTES: "1" }),
		).rejects.toThrow();
	}, 30_000);
});

describe("scheduled Postgres access", () => {
	const crons = (): string[] => {
		const block = /"crons"\s*:\s*\[([^\]]*)\]/.exec(wranglerConfig)?.[1] ?? "";
		return [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "");
	};

	it("registers only the heartbeat and the metrics sweep", () => {
		expect(timers.map((timer) => timer.name).sort()).toEqual([
			"heartbeat",
			"metrics-sweep",
		]);
	});

	it("fires the sweep at most once an hour: one fixed minute, every hour", () => {
		const [minute, hour, day, month, weekday] =
			metricsSweepTimer.cron.split(" ");
		expect(minute).toMatch(/^\d+$/);
		expect([hour, day, month, weekday]).toEqual(["*", "*", "*", "*"]);
	});

	it("runs every timer except the sweep with a database that cannot be reached", async () => {
		for (const timer of timers) {
			if (timer.name === metricsSweepTimer.name) continue;
			await expect(timer.run(unusableDb, new Date())).resolves.toBeUndefined();
		}
	});

	it("lists in the Wrangler triggers only the crons of registered timers", () => {
		expect(crons().sort()).toEqual(
			[...new Set(timers.map((timer) => timer.cron))].sort(),
		);
	});
});
