import {
	WorkflowEntrypoint,
	type WorkflowEvent,
	type WorkflowStep,
} from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { z } from "zod";
import { assertJobsEnv } from "./assert-jobs-env";
import { logJob } from "./job-log";
import { registerJobSchema } from "./registry";
import type { JobParams } from "./start-job";
import { type JobStepOptions, jobStep } from "./step";

export type JobContext = {
	env: Env;
	jobId: string;
	/** `step.do` with the job's default retry config. Return plain, serializable data. */
	step: <T extends Rpc.Serializable<T>>(
		name: string,
		callback: () => Promise<T>,
		overrides?: JobStepOptions,
	) => Promise<T>;
	/**
	 * `step.sleep`: waits without holding a Worker. Call it between steps, never inside a step callback.
	 * The name must be the same on every replay. A number is milliseconds; a string is like "30 seconds".
	 */
	sleep: (name: string, duration: WorkflowSleepDuration) => Promise<void>;
	log: (msg: string, fields?: Record<string, unknown>) => void;
};

/** Opt-out value for `workspaceIdOf`. Only the `AccountDeletion` job uses it. */
export const EXEMPT_FROM_DELETION_RULE = "exempt";

export type JobDefinition<S extends z.ZodType> = {
	type: string;
	schema: S;
	/**
	 * The workspace the job works for, read from the payload (written by server code, never the client).
	 * Before `isCurrent` runs, the wrapper completes the job without `run` when that workspace has
	 * `deletion_requested_at` set or is gone. Pass `EXEMPT_FROM_DELETION_RULE` only for `AccountDeletion`.
	 */
	workspaceIdOf:
		| ((payload: z.infer<S>) => string)
		| typeof EXEMPT_FROM_DELETION_RULE;
	/** Runs as a step after the runAt sleep (or first). Returning false completes the instance without `run`. */
	isCurrent: (payload: z.infer<S>, ctx: JobContext) => Promise<boolean>;
	run: (payload: z.infer<S>, ctx: JobContext) => Promise<void>;
};

export type DefinedJob = {
	type: string;
	Workflow: new (
		ctx: ExecutionContext,
		env: Env,
	) => WorkflowEntrypoint<Env, JobParams>;
};

async function workspaceIsLive(
	env: Env,
	workspaceId: string,
): Promise<boolean> {
	// A value that is not a UUID names no workspace; treat it as gone instead of letting the query throw and retry.
	if (!z.uuid().safeParse(workspaceId).success) return false;
	return withStepDb(
		{ connectionString: env.DATABASE_URL, wsProxy: env.DB_WS_PROXY },
		async () => {
			const result = await getDb().query(
				"SELECT 1 FROM workspace WHERE id = $1 AND deletion_requested_at IS NULL",
				[workspaceId],
			);
			return result.rows.length === 1;
		},
	);
}

export function defineJob<S extends z.ZodType>(
	definition: JobDefinition<S>,
): DefinedJob {
	registerJobSchema(definition.type, definition.schema);

	class JobWorkflow extends WorkflowEntrypoint<Env, JobParams> {
		async run(event: WorkflowEvent<JobParams>, step: WorkflowStep) {
			assertJobsEnv(this.env, "workflow");
			const jobId = event.instanceId;
			const { runAt } = event.payload;
			const payload: z.infer<S> = definition.schema.parse(
				event.payload.payload,
			);
			const ctx: JobContext = {
				env: this.env,
				jobId,
				step: (name, callback, overrides) =>
					jobStep(step, name, callback, overrides),
				sleep: (name, duration) => step.sleep(name, duration),
				log: (msg, fields) =>
					logJob("info", msg, jobId, { type: definition.type, ...fields }),
			};
			// Time only moves forward, so skipping an already finished sleep on replay is safe;
			// sleepUntil rejects a time in the past.
			try {
				if (runAt && Date.parse(runAt) > Date.now()) {
					await step.sleepUntil("wait-until-run-at", new Date(runAt));
				}
				const { workspaceIdOf } = definition;
				const current = await ctx.step("is-current", async () => {
					if (
						workspaceIdOf !== EXEMPT_FROM_DELETION_RULE &&
						!(await workspaceIsLive(this.env, workspaceIdOf(payload)))
					) {
						return false;
					}
					return definition.isCurrent(payload, ctx);
				});
				if (!current) {
					ctx.log("job_skipped");
					return { ran: false };
				}
				await definition.run(payload, ctx);
				ctx.log("job_finished");
				return { ran: true };
			} catch (error) {
				logJob("error", "job_failed", jobId, {
					type: definition.type,
					error: error instanceof Error ? error.message : String(error),
				});
				throw error;
			}
		}
	}

	return { type: definition.type, Workflow: JobWorkflow };
}
