import { runMetricsSweep } from "@app/insights";
import { writeHeartbeat } from "@app/jobs";

export type TimerEntryPoint = "scheduler" | "dev_timer";

export type Timer = {
	name: string;
	cron: string;
	run: (env: Env, now: Date) => Promise<void>;
};

export const heartbeatTimer: Timer = {
	name: "heartbeat",
	cron: "*/5 * * * *",
	run: (env, now) => writeHeartbeat(env.HEARTBEAT_KV, now),
};

export const metricsSweepTimer: Timer = {
	name: "metrics-sweep",
	cron: "7 * * * *",
	run: async (env, now) => {
		await runMetricsSweep(env, now);
	},
};

export const timers: readonly Timer[] = [heartbeatTimer, metricsSweepTimer];

function logTimer(
	level: "info" | "error",
	msg: string,
	timer: Timer,
	runId: string,
	entryPoint: TimerEntryPoint,
	error?: unknown,
): void {
	const line = JSON.stringify({
		level,
		msg,
		timer: timer.name,
		cron: timer.cron,
		runId,
		entryPoint,
		...(error === undefined
			? {}
			: { error: error instanceof Error ? error.message : String(error) }),
	});
	if (level === "error") console.error(line);
	else console.log(line);
}

async function runTimer(
	timer: Timer,
	env: Env,
	entryPoint: TimerEntryPoint,
): Promise<void> {
	const runId = crypto.randomUUID();
	try {
		await timer.run(env, new Date());
		logTimer("info", "timer_ran", timer, runId, entryPoint);
	} catch (error) {
		logTimer("error", "timer_failed", timer, runId, entryPoint, error);
		throw error;
	}
}

/** Runs every timer registered for the cron expression. Returns how many ran. */
export async function dispatchCron(
	cron: string,
	env: Env,
	registry: readonly Timer[] = timers,
): Promise<number> {
	const matching = registry.filter((timer) => timer.cron === cron);
	await Promise.all(matching.map((timer) => runTimer(timer, env, "scheduler")));
	return matching.length;
}

/** Runs one timer by name. Returns false when no timer has that name. */
export async function runTimerByName(
	name: string,
	env: Env,
	registry: readonly Timer[] = timers,
): Promise<boolean> {
	const timer = registry.find((candidate) => candidate.name === name);
	if (!timer) return false;
	await runTimer(timer, env, "dev_timer");
	return true;
}
