import {
	getAdapter,
	PermanentError,
	type ProviderAdapter,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
	vendorStep,
} from "@app/connections";
import { getDb, withStepDb } from "@app/db";
import { createChannelMetricsJob, createPostMetricsJob } from "@app/insights";
import { defineJob } from "@app/jobs";
import { createPublishJob } from "@app/scheduler";
import { z } from "zod";

export * from "../src/index";
export { default } from "../src/index";

export type TestJobCall = { jobId: string; mode: "ok" | "fail" };

export const testJobCalls: TestJobCall[] = [];

/** Order of the nap and the work step of one test-job instance. */
export const testJobOrder: { jobId: string; event: "nap" | "work" }[] = [];

export const testJob = defineJob({
	type: "test-job",
	schema: z.object({
		workspaceId: z.uuid(),
		mode: z.enum(["ok", "fail"]).default("ok"),
		current: z.boolean().default(true),
		napMs: z.number().int().optional(),
	}),
	workspaceIdOf: (payload) => payload.workspaceId,
	isCurrent: async (payload) => payload.current,
	run: async (payload, ctx) => {
		if (payload.napMs !== undefined) {
			await ctx.sleep("nap", payload.napMs);
			testJobOrder.push({ jobId: ctx.jobId, event: "nap" });
		}
		await ctx.step("work", async () => {
			testJobOrder.push({ jobId: ctx.jobId, event: "work" });
			testJobCalls.push({ jobId: ctx.jobId, mode: payload.mode });
			if (payload.mode === "fail") throw new Error("work failed on purpose");
			return { done: true };
		});
	},
});

export const TestJobWorkflow = testJob.Workflow;

export const transformJobValues: { jobId: string; value: unknown }[] = [];

export const transformJob = defineJob({
	type: "transform-job",
	schema: z.object({
		workspaceId: z.uuid(),
		value: z.string().transform(Number),
	}),
	workspaceIdOf: (payload) => payload.workspaceId,
	isCurrent: async () => true,
	run: async (payload, ctx) => {
		transformJobValues.push({ jobId: ctx.jobId, value: payload.value });
	},
});

export const TransformJobWorkflow = transformJob.Workflow;

export const rowJobRuns: { jobId: string; rowId: string; version: number }[] =
	[];

const rowJobGates = new Map<string, Promise<void>>();

/** Holds the wake-up of one row-job instance until the returned function is called, so a test changes the row first. */
export function holdRowJob(jobId: string): () => void {
	let release: () => void = () => {};
	rowJobGates.set(
		jobId,
		new Promise<void>((resolve) => {
			release = resolve;
		}),
	);
	return release;
}

/** Row-as-truth test job: runs only while its row exists, is not cancelled and has the instance's version. */
export const rowJob = defineJob({
	type: "row-job",
	schema: z.object({
		workspaceId: z.uuid(),
		rowId: z.string(),
		version: z.number().int(),
	}),
	workspaceIdOf: (payload) => payload.workspaceId,
	isCurrent: async (payload, ctx) => {
		await rowJobGates.get(ctx.jobId);
		return withStepDb(
			{
				connectionString: ctx.env.DATABASE_URL,
				wsProxy: ctx.env.DB_WS_PROXY,
			},
			async () => {
				const result = await getDb().query(
					"SELECT 1 FROM row_job_probe WHERE id = $1 AND version = $2 AND cancelled = false",
					[payload.rowId, payload.version],
				);
				return result.rows.length === 1;
			},
		);
	},
	run: async (payload, ctx) => {
		await ctx.step("work", async () => {
			rowJobRuns.push({
				jobId: ctx.jobId,
				rowId: payload.rowId,
				version: payload.version,
			});
			return { done: true };
		});
	},
});

export const RowJobWorkflow = rowJob.Workflow;

export const looseJobRuns: string[] = [];

/** A job whose schema accepts any string as the workspace id, so a test reaches the wrapper's own check. */
export const looseJob = defineJob({
	type: "loose-job",
	schema: z.object({ workspaceId: z.string() }),
	workspaceIdOf: (payload) => payload.workspaceId,
	isCurrent: async () => true,
	run: async (_payload, ctx) => {
		await ctx.step("work", async () => {
			looseJobRuns.push(ctx.jobId);
			return { done: true };
		});
	},
});

export const LooseJobWorkflow = looseJob.Workflow;

export type VendorJobEvent =
	| { jobId: string; event: "attempt" }
	| { jobId: string; event: "step"; name: string }
	| { jobId: string; event: "sleep"; name: string; duration: unknown }
	| { jobId: string; event: "result"; value: unknown };

export const vendorJobEvents: VendorJobEvent[] = [];

const vendorJobAttempts = new Map<string, number>();

const VendorAttempt = z.object({
	kind: z.enum(["ok", "retry", "unknown", "permanent", "reconnect"]),
	seconds: z.number().optional(),
});

/** Runs `vendorStep` with a scripted vendor: attempt n does `script[n]`, the last entry repeats. */
export const vendorJob = defineJob({
	type: "vendor-job",
	schema: z.object({
		workspaceId: z.uuid(),
		script: z.array(VendorAttempt).min(1),
	}),
	workspaceIdOf: (payload) => payload.workspaceId,
	isCurrent: async () => true,
	run: async (payload, ctx) => {
		const jobId = ctx.jobId;
		const recording = {
			log: ctx.log,
			step: <T extends Rpc.Serializable<T>>(
				name: string,
				callback: () => Promise<T>,
			) => {
				vendorJobEvents.push({ jobId, event: "step", name });
				return ctx.step(name, callback);
			},
			sleep: async (name: string, duration: WorkflowSleepDuration) => {
				vendorJobEvents.push({ jobId, event: "sleep", name, duration });
				await ctx.sleep(name, duration);
			},
		};
		const value = await vendorStep(recording, "fetch", async () => {
			const n = vendorJobAttempts.get(jobId) ?? 0;
			vendorJobAttempts.set(jobId, n + 1);
			vendorJobEvents.push({ jobId, event: "attempt" });
			const step = payload.script[Math.min(n, payload.script.length - 1)];
			switch (step?.kind) {
				case "retry":
					throw new RetryableError({
						message: "vendor busy",
						retryAfterSeconds: step.seconds,
					});
				case "unknown":
					throw new UnknownOutcomeError({ message: "maybe published" });
				case "permanent":
					throw new PermanentError({
						message: "rejected",
						userMessage: "The platform rejected it.",
					});
				case "reconnect":
					throw new ReconnectNeededError({ message: "token rejected" });
				default:
					return { done: true };
			}
		});
		vendorJobEvents.push({ jobId, event: "result", value });
	},
});

export const VendorJobWorkflow = vendorJob.Workflow;

/** The adapter `scripted-publish` instances publish through; null falls back to the registry. */
export const scriptedPublish: { adapter: ProviderAdapter | null } = {
	adapter: null,
};

/** The scheduler's publish job with an injectable adapter, for tests that script the vendor. */
export const scriptedPublishJob = createPublishJob({
	type: "scripted-publish",
	adapterOf: (provider, env) =>
		scriptedPublish.adapter ?? getAdapter(provider, env),
});

export const ScriptedPublishWorkflow = scriptedPublishJob.Workflow;

/** The adapter `scripted-channel-metrics` instances read through; null falls back to the registry. */
export const scriptedChannelMetrics: { adapter: ProviderAdapter | null } = {
	adapter: null,
};

export const scriptedChannelMetricsJob = createChannelMetricsJob({
	type: "scripted-channel-metrics",
	adapterOf: (provider, env) =>
		scriptedChannelMetrics.adapter ?? getAdapter(provider, env),
});

export const ScriptedChannelMetricsWorkflow =
	scriptedChannelMetricsJob.Workflow;

/** The adapter `scripted-post-metrics` instances read through; null falls back to the registry. */
export const scriptedPostMetrics: { adapter: ProviderAdapter | null } = {
	adapter: null,
};

export const scriptedPostMetricsJob = createPostMetricsJob({
	type: "scripted-post-metrics",
	adapterOf: (provider, env) =>
		scriptedPostMetrics.adapter ?? getAdapter(provider, env),
});

export const ScriptedPostMetricsWorkflow = scriptedPostMetricsJob.Workflow;
