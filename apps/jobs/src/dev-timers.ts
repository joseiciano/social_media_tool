import { WorkerEntrypoint } from "cloudflare:workers";
import { assertJobsEnv } from "@app/jobs";
import { runTimerByName, type Timer, timers } from "./timers";

export class DevTimersDisabledError extends Error {
	constructor() {
		super("dev_timers_disabled");
		this.name = "DevTimersDisabledError";
	}
}

/** Refuses unless DEV_ROUTES is "1", then runs the named timer. */
export async function runDevTimer(
	name: string,
	env: Env,
	registry: readonly Timer[] = timers,
): Promise<{ ran: boolean }> {
	if (env.DEV_ROUTES !== "1") throw new DevTimersDisabledError();
	return { ran: await runTimerByName(name, env, registry) };
}

export class DevTimers extends WorkerEntrypoint<Env> {
	run(name: string): Promise<{ ran: boolean }> {
		assertJobsEnv(this.env, "rpc");
		return runDevTimer(name, this.env);
	}
}
