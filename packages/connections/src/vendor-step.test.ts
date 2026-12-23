import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { getJobStatus, startJob } from "@app/jobs";
import { createTestUsers } from "@app/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	type VendorJobEvent,
	vendorJobEvents,
} from "../../../apps/jobs/test/test-worker";
import type { AdapterCtx } from "./contract/types";
import { bindPublishCtx, freshCredentialOf } from "./publish-ctx";
import { vendorStep } from "./vendor-step";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
const bindings = env as unknown as Record<string, Workflow>;

let workspaceId = "";
beforeAll(async () => {
	workspaceId = (await users.create("vendor-step")).workspaceId;
}, 60_000);
afterAll(() => users.cleanup());

type Attempt = {
	kind: "ok" | "retry" | "unknown" | "permanent" | "reconnect";
	seconds?: number;
};

async function runVendorJob(
	script: Attempt[],
	finalStatus: "complete" | "errored",
) {
	const id = `vendor-${crypto.randomUUID()}`;
	const workflow = bindings.VENDOR_JOB_WORKFLOW;
	if (!workflow) throw new Error("VENDOR_JOB_WORKFLOW binding missing");
	await using instance = await introspectWorkflowInstance(workflow, id);
	await instance.modify(async (m) => {
		await m.disableSleeps();
		await m.disableRetryDelays();
	});
	await startJob("vendor-job", { workspaceId, script }, { id });
	await instance.waitForStatus(finalStatus);
	const events = vendorJobEvents.filter((e) => e.jobId === id);
	const status = await getJobStatus("vendor-job", id);
	return { events, status, instance };
}

const summary = (events: VendorJobEvent[]) =>
	events.map((e) => {
		if (e.event === "attempt") return "attempt";
		if (e.event === "result") return "result";
		if (e.event === "step") return `step ${e.name}`;
		return `sleep ${e.name} ${String(e.duration)}`;
	});

describe("vendorStep", () => {
	it("returns the value of fn from one step", async () => {
		const { events } = await runVendorJob([{ kind: "ok" }], "complete");
		expect(summary(events)).toEqual(["step fetch", "attempt", "result"]);
	});

	it("retries a short wait inside the same step and records no sleep", async () => {
		const { events } = await runVendorJob(
			[{ kind: "retry", seconds: 30 }, { kind: "ok" }],
			"complete",
		);
		expect(summary(events)).toEqual([
			"step fetch",
			"attempt",
			"attempt",
			"result",
		]);
	});

	it("treats a wait of exactly 600 seconds and a wait with no seconds as short", async () => {
		const exact = await runVendorJob(
			[{ kind: "retry", seconds: 600 }, { kind: "ok" }],
			"complete",
		);
		const none = await runVendorJob(
			[{ kind: "retry" }, { kind: "ok" }],
			"complete",
		);
		for (const { events } of [exact, none]) {
			expect(events.some((e) => e.event === "sleep")).toBe(false);
			expect(events.filter((e) => e.event === "step")).toHaveLength(1);
		}
	});

	it("sleeps a long wait between steps, then runs fn in step #2", async () => {
		const { events } = await runVendorJob(
			[{ kind: "retry", seconds: 601 }, { kind: "ok" }],
			"complete",
		);
		expect(summary(events)).toEqual([
			"step fetch",
			"attempt",
			"sleep fetch wait 1 601 seconds",
			"step fetch #2",
			"attempt",
			"result",
		]);
	});

	it("allows three long waits and fails the fourth with the last RetryableError", async () => {
		const { events, status } = await runVendorJob(
			[{ kind: "retry", seconds: 700 }],
			"errored",
		);
		expect(summary(events)).toEqual([
			"step fetch",
			"attempt",
			"sleep fetch wait 1 700 seconds",
			"step fetch #2",
			"attempt",
			"sleep fetch wait 2 700 seconds",
			"step fetch #3",
			"attempt",
			"sleep fetch wait 3 700 seconds",
			"step fetch #4",
			"attempt",
		]);
		expect(status).toMatchObject({
			status: "errored",
			error: expect.stringContaining("vendor busy"),
		});
	});

	it("succeeds on the third long wait's next step", async () => {
		const long: Attempt = { kind: "retry", seconds: 700 };
		const { events } = await runVendorJob(
			[long, long, long, { kind: "ok" }],
			"complete",
		);
		expect(events.filter((e) => e.event === "sleep")).toHaveLength(3);
		expect(events.at(-1)).toMatchObject({ event: "result" });
	});

	it("never retries UnknownOutcomeError: fn runs once and the job fails", async () => {
		const { events, status } = await runVendorJob(
			[{ kind: "unknown" }, { kind: "ok" }],
			"errored",
		);
		expect(summary(events)).toEqual(["step fetch", "attempt"]);
		expect(status).toMatchObject({
			status: "errored",
			error: expect.stringContaining("maybe published"),
		});
	});

	it.each([
		["permanent", "rejected"],
		["reconnect", "token rejected"],
	] as const)("does not retry a %s error", async (kind, message) => {
		const { events, status } = await runVendorJob(
			[{ kind }, { kind: "ok" }],
			"errored",
		);
		expect(events.filter((e) => e.event === "attempt")).toHaveLength(1);
		expect(status).toMatchObject({
			status: "errored",
			error: expect.stringContaining(message),
		});
	});
});

describe("vendorStep wait log", () => {
	function fakeJob() {
		const logs: { msg: string; fields?: Record<string, unknown> }[] = [];
		const sleeps: { name: string; duration: unknown }[] = [];
		const job = {
			log: (msg: string, fields?: Record<string, unknown>) =>
				void logs.push({ msg, fields }),
			step: (async (_name: string, callback: () => Promise<unknown>) =>
				callback()) as never,
			sleep: async (name: string, duration: unknown) => {
				sleeps.push({ name, duration });
			},
		};
		return { job, logs, sleeps };
	}

	it("logs the step name and seconds only, never the vendor message", async () => {
		const { job, logs, sleeps } = fakeJob();
		const { RetryableError } = await import("./errors");
		let calls = 0;
		await vendorStep(job as never, "post", async () => {
			calls++;
			if (calls === 1) {
				throw new RetryableError({
					message: "secret-vendor-body",
					retryAfterSeconds: 3600,
				});
			}
			return 1;
		});
		expect(sleeps).toEqual([{ name: "post wait 1", duration: "3600 seconds" }]);
		expect(logs).toEqual([
			{ msg: "vendor_wait", fields: { step: "post", seconds: 3600 } },
		]);
		expect(JSON.stringify(logs)).not.toContain("secret-vendor-body");
	});
});

describe("vendorStep errors", () => {
	const job = {
		log: () => undefined,
		step: (async (_name: string, callback: () => Promise<unknown>) =>
			callback()) as never,
		sleep: async () => undefined,
	};

	it("keeps the class and fields of a typed error that is never retried", async () => {
		const { PermanentError, UnknownOutcomeError } = await import("./errors");
		const permanent = await vendorStep(job as never, "a", async () => {
			throw new PermanentError({ message: "m", userMessage: "shown" });
		}).catch((e: unknown) => e);
		expect(permanent).toBeInstanceOf(PermanentError);
		expect(permanent).toMatchObject({ userMessage: "shown" });
		const unknown = await vendorStep(job as never, "b", async () => {
			throw new UnknownOutcomeError({ message: "u" });
		}).catch((e: unknown) => e);
		expect(unknown).toBeInstanceOf(UnknownOutcomeError);
	});

	it("an infinite wait sleeps the longest allowed time, never zero", async () => {
		const { RetryableError } = await import("./errors");
		const sleeps: unknown[] = [];
		let calls = 0;
		await vendorStep(
			{
				...job,
				sleep: async (_n: string, d: unknown) => void sleeps.push(d),
			} as never,
			"c",
			async () => {
				calls++;
				if (calls === 1) {
					throw new RetryableError({
						message: "x",
						retryAfterSeconds: Number.POSITIVE_INFINITY,
					});
				}
				return 1;
			},
		);
		expect(sleeps).toEqual([`${364 * 24 * 3600} seconds`]);
	});

	it("throws RetryableError after the third long wait", async () => {
		const { RetryableError } = await import("./errors");
		const error = await vendorStep(job as never, "d", async () => {
			throw new RetryableError({ message: "q", retryAfterSeconds: 900 });
		}).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(RetryableError);
		expect(error).toMatchObject({ retryAfterSeconds: 900 });
	});
});

describe("bindPublishCtx", () => {
	const adapterCtx: AdapterCtx = {
		env: env as unknown as Env,
		fetch: vi.fn() as unknown as typeof fetch,
		log: () => undefined,
		now: () => new Date(0),
	};

	it("keeps the adapter ctx and binds step to vendorStep and sleep to the job", async () => {
		const stepNames: string[] = [];
		const sleeps: { name: string; duration: unknown }[] = [];
		const job = {
			log: () => undefined,
			step: (async (name: string, callback: () => Promise<unknown>) => {
				stepNames.push(name);
				return callback();
			}) as never,
			sleep: async (name: string, duration: unknown) => {
				sleeps.push({ name, duration });
			},
		};
		const ctx = bindPublishCtx(adapterCtx, job as never);
		expect(ctx.fetch).toBe(adapterCtx.fetch);
		expect(ctx.now()).toEqual(new Date(0));
		expect(await ctx.step("create", async () => 7)).toBe(7);
		await ctx.sleep("pause", 90);
		expect(stepNames).toEqual(["create"]);
		expect(sleeps).toEqual([{ name: "pause", duration: "90 seconds" }]);
	});

	it("has no freshCredential without a source, and freshCredentialOf then keeps the cred it was given", async () => {
		const job = {
			log: () => undefined,
			step: (async (_name: string, callback: () => Promise<unknown>) =>
				callback()) as never,
			sleep: async () => undefined,
		};
		const ctx = bindPublishCtx(adapterCtx, job as never);
		expect(ctx.freshCredential).toBeUndefined();
		const cred = { credentialId: "c" } as never;
		expect(await freshCredentialOf(ctx, cred)).toBe(cred);
	});
});
