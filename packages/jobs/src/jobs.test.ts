import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
	looseJobRuns,
	testJobCalls,
	testJobOrder,
	transformJobValues,
} from "../../../apps/jobs/test/test-worker";
import { cancelJob } from "./cancel-job";
import { defineJob } from "./define-job";
import {
	JobAlreadyExistsError,
	JobBindingMissingError,
	JobInvalidIdError,
	JobInvalidPayloadError,
	JobRunAtInvalidError,
	JobRunAtTooFarError,
	JobUnknownTypeError,
} from "./errors";
import { getJobStatus } from "./get-job-status";
import { mapInstanceStatus } from "./job-status";
import { startJob } from "./start-job";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
const bindings = env as unknown as Record<string, Workflow>;
const testWorkflow = (): Workflow => {
	const workflow = bindings.TEST_JOB_WORKFLOW;
	if (!workflow) throw new Error("TEST_JOB_WORKFLOW binding missing");
	return workflow;
};

let live = "";
const job = (extra: Record<string, unknown> = {}) => ({
	workspaceId: live,
	...extra,
});
beforeAll(async () => {
	live = (await users.create("jobs")).workspaceId;
}, 60_000);
afterAll(() => users.cleanup());

const newId = (label: string) => `${label}-${crypto.randomUUID()}`;
const callsFor = (id: string) => testJobCalls.filter((c) => c.jobId === id);
const hoursAhead = (hours: number) => new Date(Date.now() + hours * 3_600_000);
const daysAhead = (days: number) => hoursAhead(days * 24);

async function watch(id: string, options: { fastForward?: boolean } = {}) {
	const instance = await introspectWorkflowInstance(testWorkflow(), id);
	if (options.fastForward) {
		await instance.modify(async (m) => {
			await m.disableSleeps();
			await m.disableRetryDelays();
		});
	}
	return instance;
}

describe("startJob", () => {
	it("runs the work step once, only after the runAt sleep", async () => {
		const id = newId("run-at");
		await using instance = await watch(id);
		const runAt = new Date(Date.now() + 1500);
		await startJob("test-job", job(), { id, runAt });

		expect(callsFor(id)).toHaveLength(0);
		expect((await getJobStatus("test-job", id)).status).not.toBe("complete");

		await instance.waitForStatus("complete");
		expect(callsFor(id)).toHaveLength(1);
		expect(Date.now()).toBeGreaterThanOrEqual(runAt.getTime());
	});

	it("runs the work step once when there is no runAt", async () => {
		const id = newId("now");
		await using instance = await watch(id, { fastForward: true });
		await startJob("test-job", job({ mode: "ok" }), { id });
		await instance.waitForStatus("complete");
		expect(callsFor(id)).toHaveLength(1);
		expect(await getJobStatus("test-job", id)).toEqual({
			status: "complete",
			error: null,
		});
	});

	it("ctx.sleep waits between steps: the nap ends before the work step runs", async () => {
		const id = newId("nap");
		await using instance = await watch(id);
		const startedAt = Date.now();
		await startJob("test-job", job({ napMs: 1500 }), { id });
		await instance.waitForStatus("complete");
		expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1400);
		expect(
			testJobOrder.filter((e) => e.jobId === id).map((e) => e.event),
		).toEqual(["nap", "work"]);
	});

	it("ctx.sleep is skipped by disableSleeps like any Workflow sleep", async () => {
		const id = newId("nap-fast");
		await using instance = await watch(id, { fastForward: true });
		const startedAt = Date.now();
		await startJob("test-job", job({ napMs: 600_000 }), { id });
		await instance.waitForStatus("complete");
		expect(Date.now() - startedAt).toBeLessThan(60_000);
		expect(callsFor(id)).toHaveLength(1);
	});

	it("rejects a second start with the same id and runs the work once", async () => {
		const id = newId("dup");
		await using instance = await watch(id, { fastForward: true });
		await startJob("test-job", job(), { id });
		await expect(startJob("test-job", job(), { id })).rejects.toBeInstanceOf(
			JobAlreadyExistsError,
		);
		await instance.waitForStatus("complete");
		expect(callsFor(id)).toHaveLength(1);
	});

	it("skips the work step when isCurrent returns false", async () => {
		const id = newId("stale");
		await using instance = await watch(id, { fastForward: true });
		await startJob("test-job", job({ current: false }), { id });
		await instance.waitForStatus("complete");
		expect(callsFor(id)).toHaveLength(0);
		expect(await instance.getOutput()).toEqual({ ran: false });
	});

	it("accepts a runAt exactly 364 days ahead and a runAt in the past", async () => {
		const ahead = newId("far");
		const past = newId("past");
		await using a = await watch(ahead, { fastForward: true });
		await using b = await watch(past, { fastForward: true });
		await startJob("test-job", job(), { id: ahead, runAt: daysAhead(364) });
		await startJob("test-job", job(), { id: past, runAt: hoursAhead(-1) });
		await a.waitForStatus("complete");
		await b.waitForStatus("complete");
		expect(callsFor(ahead)).toHaveLength(1);
		expect(callsFor(past)).toHaveLength(1);
	});

	describe("rejects without creating an instance", () => {
		async function expectNoInstance(id: string) {
			expect((await getJobStatus("test-job", id)).status).toBe("not_found");
		}

		it.each([
			["empty", ""],
			["space", "has space"],
			["leading hyphen", "-lead"],
			["slash", "a/b"],
			["101 characters", "a".repeat(101)],
		])("invalid id: %s", async (_label, id) => {
			await expect(startJob("test-job", job(), { id })).rejects.toBeInstanceOf(
				JobInvalidIdError,
			);
		});

		it("accepts a 100 character id", async () => {
			const id = `_${"a-".repeat(49)}b`;
			expect(id).toHaveLength(100);
			await using instance = await watch(id, { fastForward: true });
			await startJob("test-job", job(), { id });
			await instance.waitForStatus("complete");
		});

		it("invalid payload", async () => {
			const id = newId("bad-payload");
			await expect(
				startJob("test-job", job({ mode: "bogus" }), { id }),
			).rejects.toBeInstanceOf(JobInvalidPayloadError);
			await expectNoInstance(id);
		});

		it("runAt more than 365 days ahead", async () => {
			const id = newId("too-far");
			await expect(
				startJob("test-job", job(), { id, runAt: daysAhead(366) }),
			).rejects.toBeInstanceOf(JobRunAtTooFarError);
			await expectNoInstance(id);
		});

		it("runAt that is not a date", async () => {
			const id = newId("bad-date");
			await expect(
				startJob("test-job", job(), { id, runAt: new Date("nope") }),
			).rejects.toBeInstanceOf(JobRunAtInvalidError);
			await expectNoInstance(id);
		});

		it("unknown job type and missing binding", async () => {
			await expect(startJob("nothing", {}, { id: "x" })).rejects.toBeInstanceOf(
				JobUnknownTypeError,
			);
			await expect(getJobStatus("nothing", "x")).rejects.toBeInstanceOf(
				JobBindingMissingError,
			);
		});
	});
});

describe("payload schema with a transform", () => {
	it("gives the job the transformed value, transformed once", async () => {
		const id = newId("transform");
		const workflow = bindings.TRANSFORM_JOB_WORKFLOW;
		if (!workflow) throw new Error("TRANSFORM_JOB_WORKFLOW binding missing");
		await using instance = await introspectWorkflowInstance(workflow, id);
		await instance.modify(async (m) => {
			await m.disableSleeps();
		});
		await startJob("transform-job", { workspaceId: live, value: "42" }, { id });
		await instance.waitForStatus("complete");
		expect(transformJobValues.filter((v) => v.jobId === id)).toEqual([
			{ jobId: id, value: 42 },
		]);
	});
});

describe("cancelJob", () => {
	it("terminates before runAt so the work step never runs", async () => {
		const id = newId("cancel");
		await using instance = await watch(id);
		await startJob("test-job", job(), { id, runAt: hoursAhead(1) });
		const result = await cancelJob("test-job", id);
		expect(result.status).toBe("terminated");
		expect(await getJobStatus("test-job", id)).toEqual({
			status: "terminated",
			error: null,
		});
		await instance.waitForStatus("terminated");
		expect(callsFor(id)).toHaveLength(0);
	});

	it("is a no-op on a finished instance and returns its final status", async () => {
		const id = newId("cancel-done");
		await using instance = await watch(id, { fastForward: true });
		await startJob("test-job", job(), { id });
		await instance.waitForStatus("complete");
		expect(await cancelJob("test-job", id)).toEqual({
			status: "complete",
			error: null,
		});
	});

	it("returns not_found for an id with no instance", async () => {
		expect(await cancelJob("test-job", newId("ghost"))).toEqual({
			status: "not_found",
			error: null,
		});
	});

	it("ignores a failed terminate and logs it", async () => {
		const stub = {
			get: async () => ({
				status: async () => ({ status: "running" }),
				terminate: async () => {
					throw new Error("terminate boom");
				},
			}),
		};
		bindings.STUBBED_JOB_WORKFLOW = stub as unknown as Workflow;
		try {
			expect((await cancelJob("stubbed-job", "x")).status).toBe("running");
		} finally {
			delete bindings.STUBBED_JOB_WORKFLOW;
		}
	});

	it("throws errors other than not found", async () => {
		bindings.BROKEN_JOB_WORKFLOW = {
			get: async () => {
				throw new Error("boom");
			},
		} as unknown as Workflow;
		try {
			await expect(cancelJob("broken-job", "x")).rejects.toThrow("boom");
		} finally {
			delete bindings.BROKEN_JOB_WORKFLOW;
		}
	});
});

describe("getJobStatus", () => {
	it("returns not_found with no error for an id with no instance", async () => {
		expect(await getJobStatus("test-job", newId("ghost"))).toEqual({
			status: "not_found",
			error: null,
		});
	});

	it("throws errors other than not found", async () => {
		bindings.BROKEN_JOB_WORKFLOW = {
			get: async () => {
				throw new Error("boom");
			},
		} as unknown as Workflow;
		try {
			await expect(getJobStatus("broken-job", "x")).rejects.toThrow("boom");
		} finally {
			delete bindings.BROKEN_JOB_WORKFLOW;
		}
	});

	it("rejects an invalid id before calling Workflows", async () => {
		await expect(getJobStatus("test-job", "bad id")).rejects.toBeInstanceOf(
			JobInvalidIdError,
		);
	});

	it.each([
		["queued", "queued"],
		["waiting", "sleeping"],
		["running", "running"],
		["rollingBack", "running"],
		["paused", "paused"],
		["waitingForPause", "paused"],
		["complete", "complete"],
		["errored", "errored"],
		["terminated", "terminated"],
		["unknown", "unknown"],
	] as const)("maps Workflows %s to %s", (from, to) => {
		expect(mapInstanceStatus({ status: from }).status).toBe(to);
	});

	it("carries the last error message", () => {
		expect(
			mapInstanceStatus({
				status: "errored",
				error: { name: "Error", message: "it broke" },
			}),
		).toEqual({ status: "errored", error: "it broke" });
	});

	it("reports running (not sleeping) during a sleep in local Miniflare, and paused when paused", async () => {
		const id = newId("sleeping");
		await using instance = await watch(id);
		await startJob("test-job", job(), { id, runAt: hoursAhead(1) });
		await instance.waitForStatus("running");
		expect((await getJobStatus("test-job", id)).status).toBe("running");
		const handle = await testWorkflow().get(id);
		await handle.pause();
		expect((await getJobStatus("test-job", id)).status).toBe("paused");
		await cancelJob("test-job", id);
	});
});

describe("step retries", () => {
	it("attempts a failing step 1 + 5 times, then ends errored with the step error", async () => {
		const id = newId("always-fails");
		await using instance = await watch(id, { fastForward: true });
		const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
		await startJob("test-job", job({ mode: "fail" }), { id });
		await instance.waitForStatus("errored");
		const lines = errorLog.mock.calls
			.map(([line]) => String(line))
			.filter((line) => line.includes('"job_failed"') && line.includes(id));
		errorLog.mockRestore();
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0] ?? "")).toMatchObject({
			level: "error",
			msg: "job_failed",
			jobId: id,
			type: "test-job",
		});

		expect(callsFor(id)).toHaveLength(6);
		const status = await getJobStatus("test-job", id);
		expect(status.status).toBe("errored");
		expect(status.error).toContain("work failed on purpose");
		expect((await instance.getError()).message).toContain(
			"work failed on purpose",
		);
	});
});

describe("job schema registry", () => {
	it("knows a job type only after the module that calls defineJob is imported", async () => {
		const type = "late-registered-job";
		await expect(startJob(type, {}, { id: "x" })).rejects.toBeInstanceOf(
			JobUnknownTypeError,
		);
		defineJob({
			type,
			schema: z.object({}),
			workspaceIdOf: () => "unused",
			isCurrent: async () => true,
			run: async () => {},
		});
		await expect(startJob(type, {}, { id: "x" })).rejects.toBeInstanceOf(
			JobBindingMissingError,
		);
	});
});

describe("deletion rule", () => {
	let doomedWorkspaceId = "";

	beforeAll(async () => {
		doomedWorkspaceId = (await users.create("doomed")).workspaceId;
		await withStepDb(
			{ connectionString: env.DATABASE_URL, wsProxy: env.DB_WS_PROXY },
			async () => {
				await getDb().query(
					"UPDATE workspace SET deletion_requested_at = now() WHERE id = $1",
					[doomedWorkspaceId],
				);
			},
		);
	}, 60_000);

	const runWith = async (workspaceId: string, label: string) => {
		const id = newId(label);
		await using instance = await watch(id, { fastForward: true });
		await startJob("test-job", job({ workspaceId }), { id });
		await instance.waitForStatus("complete");
		return callsFor(id).length;
	};

	it("completes without running when the workspace has deletion_requested_at set", async () => {
		expect(await runWith(doomedWorkspaceId, "deleting")).toBe(0);
	});

	it("completes without running when the workspace row is gone", async () => {
		expect(await runWith(crypto.randomUUID(), "gone")).toBe(0);
	});

	it("runs when the workspace is live", async () => {
		expect(await runWith(live, "live")).toBe(1);
	});

	it("treats a workspace id that is not a UUID as gone: no query error, no retries, no run", async () => {
		const workflow = bindings.LOOSE_JOB_WORKFLOW;
		if (!workflow) throw new Error("LOOSE_JOB_WORKFLOW binding missing");
		const id = newId("loose");
		await using instance = await introspectWorkflowInstance(workflow, id);
		await instance.modify(async (m) => {
			await m.disableSleeps();
		});
		await startJob("loose-job", { workspaceId: "not-a-uuid" }, { id });
		await instance.waitForStatus("complete");
		expect(await instance.getOutput()).toEqual({ ran: false });
		expect(looseJobRuns).not.toContain(id);
	});
});
