import {
	WorkflowEntrypoint,
	type WorkflowEvent,
	type WorkflowStep,
} from "cloudflare:workers";
import type { z } from "zod";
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
	log: (msg: string, fields?: Record<string, unknown>) => void;
};

export type JobDefinition<S extends z.ZodType> = {
	type: string;
	schema: S;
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
				log: (msg, fields) =>
					logJob("info", msg, jobId, { type: definition.type, ...fields }),
			};
			// Time only moves forward, so skipping an already finished sleep on replay is safe;
			// sleepUntil rejects a time in the past.
			try {
				if (runAt && Date.parse(runAt) > Date.now()) {
					await step.sleepUntil("wait-until-run-at", new Date(runAt));
				}
				const current = await ctx.step("is-current", () =>
					definition.isCurrent(payload, ctx),
				);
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
