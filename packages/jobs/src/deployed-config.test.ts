import { describe, expect, it } from "vitest";
import * as jobsWorkerMain from "../../../apps/jobs/src/index";
import jobsWranglerConfig from "../../../apps/jobs/wrangler.jsonc?raw";

describe("deployed Jobs Worker", () => {
	it("has no test-only job type in its Wrangler config or exports", () => {
		expect(jobsWranglerConfig).not.toMatch(/test-job|TestJob|TEST_JOB/);
		expect(Object.keys(jobsWorkerMain)).not.toContain("TestJobWorkflow");
	});

	it("still declares the noop smoke job", () => {
		expect(jobsWranglerConfig).toContain("NoopWorkflow");
	});
});
