import { describe, expect, it } from "vitest";
import * as jobsWorkerMain from "../../../apps/jobs/src/index";
import { timers } from "../../../apps/jobs/src/timers";
import jobsWranglerConfig from "../../../apps/jobs/wrangler.jsonc?raw";
import webWranglerConfig from "../../../apps/web/wrangler.jsonc?raw";

describe("deployed Jobs Worker", () => {
	it("has no test-only job type in its Wrangler config or exports", () => {
		expect(jobsWranglerConfig).not.toMatch(/test-job|TestJob|TEST_JOB/);
		expect(Object.keys(jobsWorkerMain)).not.toContain("TestJobWorkflow");
	});

	it("still declares the noop smoke job", () => {
		expect(jobsWranglerConfig).toContain("NoopWorkflow");
	});

	it("sets no DEV_ROUTES var on either Worker", () => {
		expect(jobsWranglerConfig).not.toContain("DEV_ROUTES");
		expect(webWranglerConfig).not.toContain("DEV_ROUTES");
	});

	it("keeps Workflow instances 30 days on every Workflow binding", () => {
		for (const raw of [jobsWranglerConfig, webWranglerConfig]) {
			const { workflows } = JSON.parse(raw) as {
				workflows: { default_retention?: unknown }[];
			};
			expect(workflows.length).toBeGreaterThan(0);
			for (const workflow of workflows) {
				expect(workflow.default_retention).toEqual({
					success_retention: "30 days",
					error_retention: "30 days",
				});
			}
		}
	});

	it("binds every Web Worker Workflow to the Jobs Worker by script_name", () => {
		const jobs = JSON.parse(jobsWranglerConfig) as { name: string };
		const web = JSON.parse(webWranglerConfig) as {
			workflows: { script_name?: string }[];
		};
		for (const workflow of web.workflows) {
			expect(workflow.script_name).toBe(jobs.name);
		}
	});

	it("lists every registered timer cron in triggers.crons", () => {
		const config = JSON.parse(jobsWranglerConfig) as {
			triggers?: { crons?: string[] };
		};
		const crons = config.triggers?.crons ?? [];
		expect(timers.length).toBeGreaterThan(0);
		for (const timer of timers) {
			expect(crons, `cron of timer ${timer.name}`).toContain(timer.cron);
		}
	});
});
