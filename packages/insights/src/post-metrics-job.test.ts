import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
	getAdapter,
	listFakeCalls,
	type PostMetrics,
	type ProviderAdapter,
	ReconnectNeededError,
	RetryableError,
	setFakeFaults,
	UnknownOutcomeError,
} from "@app/connections";
import { getDb } from "@app/db";
import { startJob } from "@app/jobs";
import { claimPost, insertPost, markPublished } from "@app/scheduler";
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
import { scriptedPostMetrics } from "../../../apps/jobs/test/test-worker";
import { postMetricsJobId } from "./post-metrics-job";
import {
	finishPostSample,
	getPostSample,
	insertPostSamples,
	listPostSamples,
} from "./sample-store";
import { SAMPLE_AGE_MS, SAMPLE_KEYS, type SampleKey } from "./sync-plan";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const workflows = env as unknown as Record<string, Workflow>;
const CAPTION = "a very private caption zq93";

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(async () => {
	vi.restoreAllMocks();
	scriptedPostMetrics.adapter = null;
	await setFakeFaults(env, { metrics: "ok" });
});

const parsed = () =>
	logs
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line) as Record<string, unknown>);

async function setup(
	options: { keys?: readonly SampleKey[]; publishVia?: "api" | "buffer" } = {},
) {
	const alice = await users.create("alice");
	return users.inRequest(async () => {
		const { channel, credentialId } = await fakeChannel(alice.workspaceId, {
			publishVia: options.publishVia ?? "api",
		});
		const scheduled = await insertPost({
			workspaceId: alice.workspaceId,
			channelId: channel.id,
			videoId: null,
			videoName: "clip.mp4",
			caption: CAPTION,
			options: {},
			scheduledAt: new Date(Date.now() - 1000),
			submissionId: crypto.randomUUID(),
		});
		const claimed = await claimPost({
			workspaceId: alice.workspaceId,
			postId: scheduled.id,
			version: scheduled.version,
		});
		const publishedAt = new Date(Date.now() - 3 * 3_600_000);
		const externalPostId = `fake-post-${crypto.randomUUID().slice(0, 8)}`;
		const post = await markPublished({
			workspaceId: alice.workspaceId,
			postId: scheduled.id,
			version: claimed?.version ?? scheduled.version,
			externalPostId,
			externalUrl: null,
			publishedVia: "api",
			now: publishedAt,
		});
		const keys = options.keys ?? SAMPLE_KEYS;
		const samples = keys.map((sampleKey) => ({
			sampleKey,
			dueAt: new Date(publishedAt.getTime() + SAMPLE_AGE_MS[sampleKey]),
		}));
		await insertPostSamples({
			workspaceId: alice.workspaceId,
			postId: post.id,
			channelId: channel.id,
			externalPostId,
			publishedAt,
			samples,
		});
		return {
			workspaceId: alice.workspaceId,
			channel,
			credentialId,
			postId: post.id,
			externalPostId,
			publishedAt,
			samples,
		};
	});
}

type Ctx = Awaited<ReturnType<typeof setup>>;

async function run(
	ctx: Ctx,
	sampleKey: SampleKey,
	options: {
		type?: "post-metrics" | "scripted-post-metrics";
		attempt?: number;
		sleeps?: boolean;
	} = {},
) {
	const type = options.type ?? "post-metrics";
	const attempt = options.attempt ?? 0;
	const id = postMetricsJobId(ctx.postId, sampleKey, attempt, type);
	const workflow =
		workflows[
			type === "post-metrics"
				? "POST_METRICS_WORKFLOW"
				: "SCRIPTED_POST_METRICS_WORKFLOW"
		];
	if (!workflow) throw new Error("workflow binding missing");
	const dueAt =
		ctx.samples.find((sample) => sample.sampleKey === sampleKey)?.dueAt ??
		new Date();
	await using instance = await introspectWorkflowInstance(workflow, id);
	await instance.modify(async (m) => {
		if (!options.sleeps) await m.disableSleeps();
		await m.disableRetryDelays();
	});
	await startJob(
		type,
		{
			workspaceId: ctx.workspaceId,
			postId: ctx.postId,
			sampleKey,
			attempt,
		},
		{ id, runAt: dueAt },
	);
	await instance.waitForStatus("complete");
	return instance.getOutput();
}

const rowOf = (ctx: Ctx, sampleKey: SampleKey) =>
	users.inRequest(() => getPostSample(ctx.workspaceId, ctx.postId, sampleKey));
const rowsOf = (ctx: Ctx) =>
	users.inRequest(() => listPostSamples(ctx.workspaceId, ctx.postId));

function scripted(
	fetchPostMetrics: ProviderAdapter["fetchPostMetrics"],
): ProviderAdapter {
	return { ...getAdapter("fake", env), fetchPostMetrics };
}

const metricsOf = (
	externalPostId: string,
	patch: Partial<PostMetrics> = {},
): PostMetrics => ({
	externalPostId,
	views: null,
	likes: null,
	comments: null,
	shares: null,
	watchMinutes: null,
	averageViewSeconds: null,
	averageViewPercent: null,
	...patch,
});

describe("post-metrics job", () => {
	it("reads the four keys of a published Fake post into done rows", async () => {
		const ctx = await setup();
		for (const key of SAMPLE_KEYS) {
			expect(await run(ctx, key)).toEqual({ ran: true });
		}
		const rows = await rowsOf(ctx);
		expect(rows).toHaveLength(4);
		for (const row of rows) {
			expect(row).toMatchObject({
				state: "done",
				reason: null,
				attempt: 0,
				views: 100,
				likes: 10,
				comments: 2,
				shares: 1,
				watchMinutes: 5,
				averageViewSeconds: 12,
				averageViewPercent: 40,
			});
			expect(row.capturedAt).toBeInstanceOf(Date);
		}
		const done = parsed().filter((line) => line.msg === "metrics_read_done");
		expect(done).toHaveLength(4);
		expect(done[0]).toMatchObject({
			workspaceId: ctx.workspaceId,
			channelId: ctx.channel.id,
			postId: ctx.postId,
			platform: "fake",
			attempt: 0,
		});
		expect(done.map((line) => line.sampleKey).sort()).toEqual(
			[...SAMPLE_KEYS].sort(),
		);
	});

	it("starts an instance whose id and run time follow the row", async () => {
		const ctx = await setup();
		const key: SampleKey = "24h";
		await run(ctx, key);
		const started = parsed().find(
			(line) =>
				line.msg === "job_started" &&
				line.jobId === postMetricsJobId(ctx.postId, key, 0),
		);
		const due = (await rowOf(ctx, key))?.dueAt;
		expect(Date.parse(String(started?.runAt))).toBe(due?.getTime());
		expect(due?.getTime()).toBe(
			ctx.publishedAt.getTime() + SAMPLE_AGE_MS["24h"],
		);
	});

	it("picks the entry by external post id, whatever the order", async () => {
		const ctx = await setup({ keys: ["7d"] });
		scriptedPostMetrics.adapter = scripted(async (_c, _cr, _ch, ids) => [
			metricsOf("someone-else", { views: 999 }),
			...ids.map((id) => metricsOf(id, { views: 42, likes: 0 })),
		]);
		await run(ctx, "7d", { type: "scripted-post-metrics" });
		expect(await rowOf(ctx, "7d")).toMatchObject({
			state: "done",
			views: 42,
			likes: 0,
			comments: null,
		});
	});

	it("ends done / no_data with nulls when every metric is null or the post is absent", async () => {
		const ctx = await setup({ keys: ["1h", "24h"] });
		scriptedPostMetrics.adapter = scripted(async (_c, _cr, _ch, ids) =>
			ids.map((id) => metricsOf(id)),
		);
		await run(ctx, "1h", { type: "scripted-post-metrics" });
		scriptedPostMetrics.adapter = scripted(async () => [
			metricsOf("another-post", { views: 5 }),
		]);
		await run(ctx, "24h", { type: "scripted-post-metrics" });
		for (const key of ["1h", "24h"] as const) {
			expect(await rowOf(ctx, key)).toMatchObject({
				state: "done",
				reason: "no_data",
				views: null,
				likes: null,
				watchMinutes: null,
			});
			expect((await rowOf(ctx, key))?.capturedAt).toBeInstanceOf(Date);
		}
		expect(
			parsed().filter((line) => line.msg === "metrics_read_no_data"),
		).toHaveLength(2);
	});

	it("ends done / no_data when the adapter has no post metrics", async () => {
		const ctx = await setup({ keys: ["1h"] });
		const { fetchPostMetrics: _omitted, ...rest } = getAdapter("fake", env);
		scriptedPostMetrics.adapter = rest as ProviderAdapter;
		await run(ctx, "1h", { type: "scripted-post-metrics" });
		expect(await rowOf(ctx, "1h")).toMatchObject({
			state: "done",
			reason: "no_data",
		});
	});

	it("ends skipped / rejected after a PermanentError and logs one line", async () => {
		const ctx = await setup({ keys: ["1h"] });
		await setFakeFaults(env, { metrics: "permanent" });
		await run(ctx, "1h");
		expect(await rowOf(ctx, "1h")).toMatchObject({
			state: "skipped",
			reason: "rejected",
			capturedAt: null,
			views: null,
		});
		const lines = parsed().filter(
			(line) => line.msg === "metrics_read_skipped",
		);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({ reason: "rejected", sampleKey: "1h" });
	});

	it("ends skipped / unavailable for an untyped error, without the vendor text in any log", async () => {
		const ctx = await setup({ keys: ["1h"] });
		let calls = 0;
		scriptedPostMetrics.adapter = scripted(async () => {
			calls += 1;
			throw new Error("boom with a vendor body");
		});
		await run(ctx, "1h", { type: "scripted-post-metrics" });
		expect(calls).toBeGreaterThan(1);
		expect(await rowOf(ctx, "1h")).toMatchObject({
			state: "skipped",
			reason: "unavailable",
		});
		expect(
			parsed().filter((line) => line.msg === "metrics_read_skipped"),
		).toHaveLength(1);
		expect(logs.join("\n")).not.toContain("vendor body");
	});

	it("does not retry an UnknownOutcomeError", async () => {
		const ctx = await setup({ keys: ["1h"] });
		let calls = 0;
		scriptedPostMetrics.adapter = scripted(async () => {
			calls += 1;
			throw new UnknownOutcomeError({ message: "lost reply" });
		});
		await run(ctx, "1h", { type: "scripted-post-metrics" });
		expect(calls).toBe(1);
		expect(await rowOf(ctx, "1h")).toMatchObject({
			state: "skipped",
			reason: "unavailable",
		});
	});

	it("skips with long_wait and does not sleep when the platform asks for more than a day", async () => {
		const ctx = await setup({ keys: ["1h"] });
		let calls = 0;
		scriptedPostMetrics.adapter = scripted(async () => {
			calls += 1;
			throw new RetryableError({
				message: "budget used",
				retryAfterSeconds: 2 * 86_400,
			});
		});
		await run(ctx, "1h", { type: "scripted-post-metrics", sleeps: true });
		expect(calls).toBe(1);
		expect(await rowOf(ctx, "1h")).toMatchObject({
			state: "skipped",
			reason: "long_wait",
		});
	});

	it("marks the row blocked when the sign-in is gone", async () => {
		const ctx = await setup({ keys: ["1h"] });
		scriptedPostMetrics.adapter = scripted(async () => {
			throw new ReconnectNeededError({ message: "revoked" });
		});
		await run(ctx, "1h", { type: "scripted-post-metrics" });
		expect(await rowOf(ctx, "1h")).toMatchObject({
			state: "blocked",
			reason: "reconnect_needed",
			attempt: 0,
		});
		expect(
			parsed().find((line) => line.msg === "metrics_read_blocked"),
		).toMatchObject({ reason: "reconnect_needed" });
	});

	it("blocks the row with reason buffer and makes no vendor call for a Buffer channel", async () => {
		const ctx = await setup({ keys: ["1h"], publishVia: "buffer" });
		let calls = 0;
		scriptedPostMetrics.adapter = scripted(async () => {
			calls += 1;
			return [];
		});
		await run(ctx, "1h", { type: "scripted-post-metrics" });
		expect(calls).toBe(0);
		expect(await rowOf(ctx, "1h")).toMatchObject({
			state: "blocked",
			reason: "buffer",
			attempt: 0,
			views: null,
			capturedAt: null,
		});
		expect(
			parsed().find((line) => line.msg === "metrics_read_blocked"),
		).toMatchObject({ reason: "buffer", postId: ctx.postId });
	});

	it("blocks the row with reason reconnect_needed and makes no vendor call when the account needs a new sign-in", async () => {
		const ctx = await setup({ keys: ["1h"] });
		await users.inRequest(() =>
			getDb().query(
				"UPDATE provider_credential SET status = 'reconnect_needed' WHERE id = $1",
				[ctx.credentialId],
			),
		);
		await run(ctx, "1h");
		expect(await rowOf(ctx, "1h")).toMatchObject({
			state: "blocked",
			reason: "reconnect_needed",
			attempt: 0,
			views: null,
		});
		await users.inRequest(async () => {
			expect(await listFakeCalls(env, ctx.credentialId)).toEqual([]);
		});
		expect(
			parsed().find((line) => line.msg === "metrics_read_blocked"),
		).toMatchObject({ reason: "reconnect_needed" });
	});

	it("marks the credential and blocks the row when the platform answers reconnect at read time", async () => {
		const ctx = await setup({ keys: ["1h"] });
		await setFakeFaults(env, { metrics: "reconnect" });
		await run(ctx, "1h");
		expect(await rowOf(ctx, "1h")).toMatchObject({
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
		const ctx = await setup({ keys: ["1h"] });
		let calls = 0;
		scriptedPostMetrics.adapter = scripted(async (_c, _cr, _ch, ids) => {
			calls += 1;
			if (calls === 1) {
				throw new RetryableError({
					message: "slow down",
					retryAfterSeconds: 7_200,
				});
			}
			return ids.map((id) => metricsOf(id, { views: 8 }));
		});
		await run(ctx, "1h", { type: "scripted-post-metrics" });
		expect(calls).toBe(2);
		expect(await rowOf(ctx, "1h")).toMatchObject({ state: "done", views: 8 });
		const waits = parsed().filter((line) => line.msg === "vendor_wait");
		expect(waits).toHaveLength(1);
		expect(waits[0]).toMatchObject({ seconds: 7_200 });
	});

	it("ends skipped / unavailable after the fourth long wait", async () => {
		const ctx = await setup({ keys: ["1h"] });
		let calls = 0;
		scriptedPostMetrics.adapter = scripted(async () => {
			calls += 1;
			throw new RetryableError({
				message: "slow down",
				retryAfterSeconds: 601,
			});
		});
		await run(ctx, "1h", { type: "scripted-post-metrics" });
		expect(calls).toBe(4);
		expect(await rowOf(ctx, "1h")).toMatchObject({
			state: "skipped",
			reason: "unavailable",
		});
		expect(parsed().filter((line) => line.msg === "vendor_wait")).toHaveLength(
			3,
		);
	});

	it("exits with no vendor call and no write for a stale attempt", async () => {
		const ctx = await setup({ keys: ["1h"] });
		await users.inRequest(() =>
			getDb().query(
				"UPDATE post_metric_sample SET attempt = 3 WHERE post_id = $1",
				[ctx.postId],
			),
		);
		expect(await run(ctx, "1h", { attempt: 2 })).toEqual({ ran: false });
		expect(await rowOf(ctx, "1h")).toMatchObject({
			state: "pending",
			attempt: 3,
			views: null,
		});
		await users.inRequest(async () => {
			expect(await listFakeCalls(env, ctx.credentialId)).toEqual([]);
		});
	});

	it("exits with no vendor call when the workspace is under deletion", async () => {
		const ctx = await setup({ keys: ["1h"] });
		await users.inRequest(() =>
			getDb().query(
				"UPDATE workspace SET deletion_requested_at = now() WHERE id = $1",
				[ctx.workspaceId],
			),
		);
		expect(await run(ctx, "1h")).toEqual({ ran: false });
		expect(await rowOf(ctx, "1h")).toMatchObject({ state: "pending" });
		await users.inRequest(async () => {
			expect(await listFakeCalls(env, ctx.credentialId)).toEqual([]);
		});
	});

	it("makes no second vendor call and writes nothing when the row is restarted during a sleep", async () => {
		const ctx = await setup({ keys: ["1h"] });
		let calls = 0;
		scriptedPostMetrics.adapter = scripted(async () => {
			calls += 1;
			await getDb().query(
				"UPDATE post_metric_sample SET attempt = 1 WHERE post_id = $1",
				[ctx.postId],
			);
			throw new RetryableError({
				message: "slow down",
				retryAfterSeconds: 700,
			});
		});
		await run(ctx, "1h", { type: "scripted-post-metrics" });
		expect(calls).toBe(1);
		expect(await rowOf(ctx, "1h")).toMatchObject({
			state: "pending",
			attempt: 1,
			views: null,
			capturedAt: null,
		});
		expect(
			parsed().filter((line) => line.msg?.toString().startsWith("metrics_")),
		).toEqual([]);
	});

	it("does nothing on a second write for the same row", async () => {
		const ctx = await setup({ keys: ["1h"] });
		await run(ctx, "1h");
		const before = await rowOf(ctx, "1h");
		const second = await users.inRequest(() =>
			finishPostSample({
				workspaceId: ctx.workspaceId,
				postId: ctx.postId,
				sampleKey: "1h",
				attempt: 0,
				result: {
					kind: "done",
					reading: {
						views: 1,
						likes: 1,
						comments: 1,
						shares: 1,
						watchMinutes: 1,
						averageViewSeconds: 1,
						averageViewPercent: 1,
					},
					now: new Date(),
				},
			}),
		);
		expect(second).toBe(false);
		expect(await rowOf(ctx, "1h")).toEqual(before);
	});

	it("keeps tokens, captions and vendor bodies out of every log line", async () => {
		const ctx = await setup({ keys: ["1h"] });
		await run(ctx, "1h");
		const all = logs.join("\n");
		expect(all).not.toContain("fake-at-secret-token");
		expect(all).not.toContain("fake-rt-");
		expect(all).not.toContain(CAPTION);
		for (const line of parsed().filter(
			(entry) => entry.postId === ctx.postId,
		)) {
			expect(line.workspaceId).toBe(ctx.workspaceId);
		}
	});
});
