import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
	getAdapter,
	listFakeCalls,
	PermanentError,
	type ProviderAdapter,
	ReconnectNeededError,
	RetryableError,
	setFakeFaults,
	UnknownOutcomeError,
} from "@app/connections";
import { getDb } from "@app/db";
import { startJob } from "@app/jobs";
import { fakeChannel } from "@app/scheduler/testing";
import { createTestUsers } from "@app/testing";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { scriptedChannelMetrics } from "../../../apps/jobs/test/test-worker";
import { channelMetricsJobId } from "./channel-metrics-job";
import {
	getChannelPlan,
	insertChannelPlan,
	listChannelSamples,
} from "./sample-store";
import { nextHh07 } from "./sync-plan";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const workflows = env as unknown as Record<string, Workflow>;
const HOUR = 3_600_000;

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(async () => {
	vi.restoreAllMocks();
	scriptedChannelMetrics.adapter = null;
	await setFakeFaults(env, { metrics: "ok" });
});

const parsed = () =>
	logs
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line) as Record<string, unknown>);

/** A due time 2 hours before the next hh:07 slot: old + 24 hours is still ahead of now. */
const recentDue = () => new Date(nextHh07(new Date()).getTime() - 2 * HOUR);

async function setup(
	options: { dueAt?: Date; publishVia?: "api" | "buffer" } = {},
) {
	const alice = await users.create("alice");
	return users.inRequest(async () => {
		const { channel, credentialId } = await fakeChannel(alice.workspaceId, {
			publishVia: options.publishVia ?? "api",
		});
		const dueAt = options.dueAt ?? recentDue();
		await insertChannelPlan({
			workspaceId: alice.workspaceId,
			channelId: channel.id,
			dueAt,
		});
		return { workspaceId: alice.workspaceId, channel, credentialId, dueAt };
	});
}

type Ctx = Awaited<ReturnType<typeof setup>>;

async function run(
	ctx: Ctx,
	options: {
		type?: "channel-metrics" | "scripted-channel-metrics";
		attempt?: number;
		sleeps?: boolean;
	} = {},
) {
	const type = options.type ?? "channel-metrics";
	const attempt = options.attempt ?? 0;
	const id = channelMetricsJobId(ctx.channel.id, attempt, type);
	const workflow =
		workflows[
			type === "channel-metrics"
				? "CHANNEL_METRICS_WORKFLOW"
				: "SCRIPTED_CHANNEL_METRICS_WORKFLOW"
		];
	if (!workflow) throw new Error("workflow binding missing");
	await using instance = await introspectWorkflowInstance(workflow, id);
	await instance.modify(async (m) => {
		if (!options.sleeps) await m.disableSleeps();
		await m.disableRetryDelays();
	});
	await startJob(
		type,
		{ workspaceId: ctx.workspaceId, channelId: ctx.channel.id, attempt },
		{ id, runAt: ctx.dueAt },
	);
	await instance.waitForStatus("complete");
	return instance.getOutput();
}

const planOf = (ctx: Ctx) =>
	users.inRequest(() => getChannelPlan(ctx.workspaceId, ctx.channel.id));
const samplesOf = (ctx: Ctx) =>
	users.inRequest(() => listChannelSamples(ctx.workspaceId, ctx.channel.id));
const startedLine = (ctx: Ctx, attempt: number, type = "channel-metrics") =>
	parsed().find(
		(line) =>
			line.msg === "job_started" &&
			line.jobId === channelMetricsJobId(ctx.channel.id, attempt, type),
	);

function scripted(
	fetchAccountMetrics: ProviderAdapter["fetchAccountMetrics"],
	platform: "x" | "fake" = "fake",
): ProviderAdapter {
	return {
		...getAdapter("fake", env),
		platforms: [platform],
		fetchAccountMetrics,
	};
}

describe("channel-metrics job", () => {
	it("writes the day's sample, moves the plan 24 hours and starts the next instance", async () => {
		const ctx = await setup();
		expect(await run(ctx)).toEqual({ ran: true });
		const [sample] = await samplesOf(ctx);
		expect(await samplesOf(ctx)).toHaveLength(1);
		expect(sample).toMatchObject({
			followers: 1000,
			audience: [{ ageGroup: "25-34", gender: "female", percent: 100 }],
		});
		expect(sample?.day).toBe(sample?.capturedAt.toISOString().slice(0, 10));
		const plan = await planOf(ctx);
		expect(plan).toMatchObject({ state: "pending", attempt: 1 });
		expect(plan?.dueAt.getTime()).toBe(ctx.dueAt.getTime() + 24 * HOUR);
		const next = startedLine(ctx, 1);
		expect(Date.parse(String(next?.runAt))).toBe(plan?.dueAt.getTime());
		await expect(
			workflows.CHANNEL_METRICS_WORKFLOW?.get(
				channelMetricsJobId(ctx.channel.id, 1),
			),
		).resolves.toBeDefined();
		const done = parsed().find((line) => line.msg === "metrics_read_done");
		expect(done).toMatchObject({
			workspaceId: ctx.workspaceId,
			channelId: ctx.channel.id,
			platform: "fake",
			attempt: 0,
		});
		expect(typeof done?.jobId).toBe("string");
	});

	it("moves an X plan 168 hours", async () => {
		const ctx = await setup();
		scriptedChannelMetrics.adapter = scripted(
			async () => ({ followers: 7, audience: null }),
			"x",
		);
		await run(ctx, { type: "scripted-channel-metrics" });
		const plan = await planOf(ctx);
		expect(plan?.dueAt.getTime()).toBe(ctx.dueAt.getTime() + 168 * HOUR);
		expect((await samplesOf(ctx))[0]).toMatchObject({
			followers: 7,
			audience: null,
		});
	});

	it("rounds now up to the next hh:07 when the old due time plus the interval is not ahead", async () => {
		const ctx = await setup({
			dueAt: new Date(Date.now() - 3 * 24 * HOUR),
		});
		await run(ctx);
		const plan = await planOf(ctx);
		const slot = plan?.dueAt ?? new Date(0);
		expect(slot.getUTCMinutes()).toBe(7);
		expect(slot.getTime()).toBeGreaterThanOrEqual(Date.now() - 60_000);
		expect(slot.getTime()).toBeLessThanOrEqual(Date.now() + HOUR);
	});

	it("replaces the sample of the same UTC day", async () => {
		const ctx = await setup();
		let followers = 10;
		scriptedChannelMetrics.adapter = scripted(async () => ({
			followers: followers++,
			audience: null,
		}));
		await run(ctx, { type: "scripted-channel-metrics" });
		await users.inRequest(() =>
			getDb().query(
				"UPDATE channel_metric_plan SET attempt = 5, due_at = $2 WHERE channel_id = $1",
				[ctx.channel.id, ctx.dueAt],
			),
		);
		await run(ctx, { type: "scripted-channel-metrics", attempt: 5 });
		const samples = await samplesOf(ctx);
		expect(samples).toHaveLength(1);
		expect(samples[0]?.followers).toBe(11);
		expect((await planOf(ctx))?.attempt).toBe(6);
	});

	it("stores a null count as null, and stores nothing when every metric is null", async () => {
		const ctx = await setup();
		scriptedChannelMetrics.adapter = scripted(async () => ({
			followers: null,
			audience: [{ ageGroup: "18-24", gender: "male", percent: 5 }],
		}));
		await run(ctx, { type: "scripted-channel-metrics" });
		expect((await samplesOf(ctx))[0]).toMatchObject({ followers: null });

		const other = await setup();
		scriptedChannelMetrics.adapter = scripted(async () => ({
			followers: null,
			audience: null,
		}));
		await run(other, { type: "scripted-channel-metrics" });
		expect(await samplesOf(other)).toEqual([]);
		expect((await planOf(other))?.attempt).toBe(1);
		expect(parsed().some((line) => line.msg === "metrics_read_no_data")).toBe(
			true,
		);
	});

	it("stores nothing and still moves the plan when the adapter has no account metrics", async () => {
		const ctx = await setup();
		const { fetchAccountMetrics: _omitted, ...rest } = getAdapter("fake", env);
		scriptedChannelMetrics.adapter = rest as ProviderAdapter;
		await run(ctx, { type: "scripted-channel-metrics" });
		expect(await samplesOf(ctx)).toEqual([]);
		expect((await planOf(ctx))?.attempt).toBe(1);
	});

	it("logs metrics_read_skipped, writes no sample and still moves the plan after a permanent fault", async () => {
		const ctx = await setup();
		await setFakeFaults(env, { metrics: "permanent" });
		expect(await run(ctx)).toEqual({ ran: true });
		expect(await samplesOf(ctx)).toEqual([]);
		expect((await planOf(ctx))?.attempt).toBe(1);
		const skipped = parsed().find(
			(line) => line.msg === "metrics_read_skipped",
		);
		expect(skipped).toMatchObject({ reason: "rejected", platform: "fake" });
		expect(startedLine(ctx, 1)).toBeDefined();
	});

	it("skips with long_wait and does not sleep when the platform asks for more than a day", async () => {
		const ctx = await setup();
		let calls = 0;
		scriptedChannelMetrics.adapter = scripted(async () => {
			calls += 1;
			throw new RetryableError({
				message: "budget used",
				retryAfterSeconds: 2 * 86_400,
			});
		});
		await run(ctx, { type: "scripted-channel-metrics", sleeps: true });
		expect(calls).toBe(1);
		expect(
			parsed().find((line) => line.msg === "metrics_read_skipped"),
		).toMatchObject({ reason: "long_wait" });
		expect((await planOf(ctx))?.attempt).toBe(1);
	});

	it("maps another error to unavailable and a PermanentError to rejected", async () => {
		const ctx = await setup();
		scriptedChannelMetrics.adapter = scripted(async () => {
			throw new Error("boom with a vendor body");
		});
		await run(ctx, { type: "scripted-channel-metrics" });
		const line = parsed().find((entry) => entry.msg === "metrics_read_skipped");
		expect(line).toMatchObject({ reason: "unavailable" });
		expect(logs.join("\n")).not.toContain("vendor body");

		const other = await setup();
		scriptedChannelMetrics.adapter = scripted(async () => {
			throw new PermanentError({ message: "no", userMessage: "No." });
		});
		await run(other, { type: "scripted-channel-metrics" });
		expect(
			parsed()
				.filter((entry) => entry.msg === "metrics_read_skipped")
				.at(-1),
		).toMatchObject({ reason: "rejected", channelId: other.channel.id });
	});

	it("blocks the plan row when the sign-in is gone and starts no next instance", async () => {
		const ctx = await setup();
		scriptedChannelMetrics.adapter = scripted(async () => {
			throw new ReconnectNeededError({ message: "revoked" });
		});
		await run(ctx, { type: "scripted-channel-metrics" });
		expect(await planOf(ctx)).toMatchObject({
			state: "blocked",
			reason: "reconnect_needed",
			attempt: 0,
		});
		expect(startedLine(ctx, 1, "scripted-channel-metrics")).toBeUndefined();
		expect(
			parsed().find((line) => line.msg === "metrics_read_blocked"),
		).toMatchObject({ reason: "reconnect_needed" });
	});

	it("blocks the plan row with reason buffer, with no vendor call and no next instance, for a Buffer channel", async () => {
		const ctx = await setup({ publishVia: "buffer" });
		let calls = 0;
		scriptedChannelMetrics.adapter = scripted(async () => {
			calls += 1;
			return { followers: 1, audience: null };
		});
		await run(ctx, { type: "scripted-channel-metrics" });
		expect(calls).toBe(0);
		expect(await planOf(ctx)).toMatchObject({
			state: "blocked",
			reason: "buffer",
			attempt: 0,
		});
		expect(await samplesOf(ctx)).toEqual([]);
		expect(startedLine(ctx, 1, "scripted-channel-metrics")).toBeUndefined();
		expect(
			parsed().find((line) => line.msg === "metrics_read_blocked"),
		).toMatchObject({ reason: "buffer", channelId: ctx.channel.id });
	});

	it("blocks the plan row with reason reconnect_needed and makes no vendor call when the account needs a new sign-in", async () => {
		const ctx = await setup();
		await users.inRequest(() =>
			getDb().query(
				"UPDATE provider_credential SET status = 'reconnect_needed' WHERE id = $1",
				[ctx.credentialId],
			),
		);
		await run(ctx);
		expect(await planOf(ctx)).toMatchObject({
			state: "blocked",
			reason: "reconnect_needed",
			attempt: 0,
		});
		await users.inRequest(async () => {
			expect(await listFakeCalls(env, ctx.credentialId)).toEqual([]);
		});
		expect(startedLine(ctx, 1)).toBeUndefined();
	});

	it("marks the credential and blocks the plan row when the platform answers reconnect at read time", async () => {
		const ctx = await setup();
		await setFakeFaults(env, { metrics: "reconnect" });
		await run(ctx);
		expect(await planOf(ctx)).toMatchObject({
			state: "blocked",
			reason: "reconnect_needed",
		});
		const status = await users.inRequest(() =>
			getDb().query("SELECT status FROM provider_credential WHERE id = $1", [
				ctx.credentialId,
			]),
		);
		expect(status.rows[0]).toMatchObject({ status: "reconnect_needed" });
	});

	it("sleeps once for a two-hour wait, then reads again", async () => {
		const ctx = await setup();
		let calls = 0;
		scriptedChannelMetrics.adapter = scripted(async () => {
			calls += 1;
			if (calls === 1) {
				throw new RetryableError({
					message: "slow down",
					retryAfterSeconds: 7_200,
				});
			}
			return { followers: 55, audience: null };
		});
		await run(ctx, { type: "scripted-channel-metrics" });
		expect(calls).toBe(2);
		expect((await samplesOf(ctx))[0]).toMatchObject({ followers: 55 });
		const waits = parsed().filter((line) => line.msg === "vendor_wait");
		expect(waits).toHaveLength(1);
		expect(waits[0]).toMatchObject({ seconds: 7_200 });
	});

	it("skips with unavailable after the fourth long wait and still moves the plan", async () => {
		const ctx = await setup();
		let calls = 0;
		scriptedChannelMetrics.adapter = scripted(async () => {
			calls += 1;
			throw new RetryableError({
				message: "slow down",
				retryAfterSeconds: 601,
			});
		});
		await run(ctx, { type: "scripted-channel-metrics" });
		expect(calls).toBe(4);
		expect(
			parsed().find((line) => line.msg === "metrics_read_skipped"),
		).toMatchObject({ reason: "unavailable" });
		expect(await samplesOf(ctx)).toEqual([]);
		expect((await planOf(ctx))?.attempt).toBe(1);
	});

	it("does not retry an UnknownOutcomeError and skips with unavailable", async () => {
		const ctx = await setup();
		let calls = 0;
		scriptedChannelMetrics.adapter = scripted(async () => {
			calls += 1;
			throw new UnknownOutcomeError({ message: "lost reply" });
		});
		await run(ctx, { type: "scripted-channel-metrics" });
		expect(calls).toBe(1);
		expect(
			parsed().find((line) => line.msg === "metrics_read_skipped"),
		).toMatchObject({ reason: "unavailable" });
		expect((await planOf(ctx))?.attempt).toBe(1);
	});

	it("exits with no vendor call for a stale attempt", async () => {
		const ctx = await setup();
		await users.inRequest(() =>
			getDb().query(
				"UPDATE channel_metric_plan SET attempt = 3 WHERE channel_id = $1",
				[ctx.channel.id],
			),
		);
		expect(await run(ctx, { attempt: 2 })).toEqual({ ran: false });
		expect(await samplesOf(ctx)).toEqual([]);
		expect((await planOf(ctx))?.attempt).toBe(3);
		await users.inRequest(async () => {
			expect(await listFakeCalls(env, ctx.credentialId)).toEqual([]);
		});
	});

	it("exits with no vendor call when the workspace is under deletion", async () => {
		const ctx = await setup();
		await users.inRequest(() =>
			getDb().query(
				"UPDATE workspace SET deletion_requested_at = now() WHERE id = $1",
				[ctx.workspaceId],
			),
		);
		expect(await run(ctx)).toEqual({ ran: false });
		expect(await samplesOf(ctx)).toEqual([]);
		await users.inRequest(async () => {
			expect(await listFakeCalls(env, ctx.credentialId)).toEqual([]);
		});
	});

	it("ends at isCurrent when the plan row is blocked or gone", async () => {
		const ctx = await setup();
		await users.inRequest(() =>
			getDb().query(
				"UPDATE channel_metric_plan SET state = 'blocked', reason = 'buffer' WHERE channel_id = $1",
				[ctx.channel.id],
			),
		);
		expect(await run(ctx)).toEqual({ ran: false });
		await users.inRequest(() =>
			getDb().query("DELETE FROM channel_metric_plan WHERE channel_id = $1", [
				ctx.channel.id,
			]),
		);
		expect(await run(ctx, { attempt: 9 })).toEqual({ ran: false });
		expect(await samplesOf(ctx)).toEqual([]);
	});

	it("keeps tokens and vendor bodies out of every log line", async () => {
		const ctx = await setup();
		await run(ctx);
		const all = logs.join("\n");
		expect(all).not.toContain("fake-at-secret-token");
		expect(all).not.toContain("fake-rt-");
		expect(all).not.toContain("25-34");
		for (const line of parsed().filter(
			(entry) => entry.channelId === ctx.channel.id,
		)) {
			expect(line.workspaceId).toBe(ctx.workspaceId);
		}
	});
});
