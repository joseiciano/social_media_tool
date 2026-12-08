import { ConfigError, checkEnv, jobsEnvSchema } from "@app/config";

export type JobsEntryPoint = "fetch" | "scheduled" | "workflow" | "rpc";

/** Throws a ConfigError naming each missing binding or secret. Logs one JSON line first. */
export function assertJobsEnv(env: unknown, entryPoint: JobsEntryPoint): void {
	try {
		checkEnv("jobs", jobsEnvSchema, env);
	} catch (error) {
		if (error instanceof ConfigError) {
			console.error(
				JSON.stringify({
					level: "error",
					msg: "config_invalid",
					requestId: crypto.randomUUID(),
					worker: "jobs",
					entryPoint,
					missing: error.missing,
				}),
			);
		}
		throw error;
	}
}
