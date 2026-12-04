import { defineJob } from "@app/jobs";
import { z } from "zod";

export * from "../src/index";
export { default } from "../src/index";

export type TestJobCall = { jobId: string; mode: "ok" | "fail" };

export const testJobCalls: TestJobCall[] = [];

export const testJob = defineJob({
	type: "test-job",
	schema: z.object({
		mode: z.enum(["ok", "fail"]).default("ok"),
		current: z.boolean().default(true),
	}),
	isCurrent: async (payload) => payload.current,
	run: async (payload, ctx) => {
		await ctx.step("work", async () => {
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
	schema: z.string().transform(Number),
	isCurrent: async () => true,
	run: async (payload, ctx) => {
		transformJobValues.push({ jobId: ctx.jobId, value: payload });
	},
});

export const TransformJobWorkflow = transformJob.Workflow;
