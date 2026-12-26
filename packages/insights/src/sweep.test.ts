import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { getAdapter, listChannels } from "@app/connections";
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
import { channelMetricsJobId } from "./channel-metrics-job";
import { postMetricsJobId } from "./post-metrics-job";
import {
	getChannelPlan,
	insertChannelPlan,
	insertPostSamples,
	listChannelSamples,
	listPostSamples,
} from "./sample-store";
import { runMetricsSweep, type SweepOptions } from "./sweep";
import { nextHh07, SAMPLE_KEYS, type SampleKey } from "./sync-plan";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const workflows = env as unknown as Record<string, Workflow>;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CAPTION = "a very private caption zq93";

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
	vi.spyOn(console, "error").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());

const parsed = () =>
	logs
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line) as Record<string, unknown>);

/**
 * The sweep visits every workspace, and other test files share the database. These tests only let it
 * look at their own workspaces.
 */
function sweepOf(
	workspaceIds: string[],
	options: SweepOptions = {},
	now = new Date(),
) {
	const channelsOf: typeof listChannels = async (workspaceId, opts) =>
		workspaceIds.includes(workspaceId) ? listChannels(workspaceId, opts) : [];
	return runMetricsSweep(env, now, { channelsOf, ...options });
}

async function newWorkspace(name: string) {
	return users.create(name);
}

async function publish(input: {
	workspaceId: string;
	channelId: string;
	publishedAt: Date;
	publishedVia?: "api" | "buffer";
}) {
	return users.inRequest(async () => {
		const scheduled = await insertPost({
			workspaceId: input.workspaceId,
			channelId: input.channelId,
			videoId: null,
			videoName: "clip.mp4",
			caption: CAPTION,
			options: {},
			scheduledAt: new Date(Date.now() - 1000),
			submissionId: crypto.randomUUID(),
		});
		const claimed = await claimPost({
			workspaceId: input.workspaceId,
			postId: scheduled.id,
			version: scheduled.version,
		});
		const post = await markPublished({
			workspaceId: input.workspaceId,
			postId: scheduled.id,
			version: claimed?.version ?? scheduled.version,
			externalPostId: `fake-post-${crypto.randomUUID().slice(0, 8)}`,
			externalUrl: null,
			publishedVia: input.publishedVia ?? "api",
			now: input.publishedAt,
		});
		return post.id;
	});
}

async function setup(
	options: { age?: number; publishVia?: "api" | "buffer" } = {},
) {
	const user = await newWorkspace("alice");
	const { channel, credentialId } = await users.inRequest(() =>
		fakeChannel(user.workspaceId, { publishVia: options.publishVia ?? "api" }),
	);
	const publishedAt = new Date(Date.now() - (options.age ?? 3 * HOUR));
	const postId = await publish({
		workspaceId: user.workspaceId,
		channelId: channel.id,
		publishedAt,
	});
	return {
		workspaceId: user.workspaceId,
		channel,
		credentialId,
		postId,
		publishedAt,
	};
}

const rowsOf = (workspaceId: string, postId: string) =>
	users.inRequest(() => listPostSamples(workspaceId, postId));

type Ctx = Awaited<ReturnType<typeof setup>>;

type Seed = {
	state: "pending" | "blocked";
	dueAt: Date;
	attempt?: number;
	startedAt?: Date;
};

/**
 * Four rows for the post written straight to the table, so the sweep plans nothing new for it. The
 * keys in `rows` get the given state and dates; the other keys end `skipped`.
 */
async function seedPostRows(ctx: Ctx, rows: Partial<Record<SampleKey, Seed>>) {
	await users.inRequest(async () => {
		await insertPostSamples({
			workspaceId: ctx.workspaceId,
			postId: ctx.postId,
			channelId: ctx.channel.id,
			externalPostId: "seeded-post",
			publishedAt: ctx.publishedAt,
			samples: SAMPLE_KEYS.map((sampleKey) => ({
				sampleKey,
				dueAt: new Date(),
			})),
		});
		for (const sampleKey of SAMPLE_KEYS) {
			const seed = rows[sampleKey];
			await getDb().query(
				"UPDATE post_metric_sample SET state = $3, reason = $4, due_at = $5, attempt = $6, attempt_started_at = $7 WHERE post_id = $1 AND sample_key = $2",
				seed
					? [
							ctx.postId,
							sampleKey,
							seed.state,
							seed.state === "blocked" ? "reconnect_needed" : null,
							seed.dueAt,
							seed.attempt ?? 0,
							seed.startedAt ?? seed.dueAt,
						]
					: [
							ctx.postId,
							sampleKey,
							"skipped",
							"unavailable",
							new Date(),
							0,
							new Date(),
						],
			);
		}
	});
}

/** A plan row for the channel; with no `seed` it is healthy (pending, due in two hours). */
async function seedPlan(ctx: Ctx, seed?: Seed) {
	await users.inRequest(async () => {
		await insertChannelPlan({
			workspaceId: ctx.workspaceId,
			channelId: ctx.channel.id,
			dueAt: seed?.dueAt ?? new Date(Date.now() + 2 * HOUR),
		});
		if (!seed) return;
		await getDb().query(
			"UPDATE channel_metric_plan SET state = $2, reason = $3, due_at = $4, attempt = $5, attempt_started_at = $6 WHERE channel_id = $1",
			[
				ctx.channel.id,
				seed.state,
				seed.state === "blocked" ? "reconnect_needed" : null,
				seed.dueAt,
				seed.attempt ?? 0,
				seed.startedAt ?? seed.dueAt,
			],
		);
	});
}

const planOf = (ctx: Ctx) =>
	users.inRequest(() => getChannelPlan(ctx.workspaceId, ctx.channel.id));

const samplesCount = async (ctx: Ctx) =>
	(
		await users.inRequest(() =>
			listChannelSamples(ctx.workspaceId, ctx.channel.id),
		)
	).length;

const needsSignIn = (ctx: Ctx, status: "active" | "reconnect_needed") =>
	users.inRequest(() =>
		getDb().query("UPDATE provider_credential SET status = $2 WHERE id = $1", [
			ctx.credentialId,
			status,
		]),
	);

const startedRunAts = () =>
	parsed()
		.filter((line) => line.msg === "job_started")
		.map((line) => String(line.runAt));

describe("metrics sweep", () => {
	it("plans an account chain and four readings for a new post, and a second sweep plans nothing", async () => {
		const ctx = await setup({ age: 10 * 60_000 });
		const result = await sweepOf([ctx.workspaceId]);
		expect(result).toMatchObject({
			channelPlans: 1,
			postRows: 4,
			failedStarts: 0,
			failedWorkspaces: 0,
		});

		const plan = await users.inRequest(() =>
			getChannelPlan(ctx.workspaceId, ctx.channel.id),
		);
		expect(plan).toMatchObject({ state: "pending", attempt: 0 });
		const rows = await rowsOf(ctx.workspaceId, ctx.postId);
		expect(rows.map((row) => row.sampleKey).sort()).toEqual(
			[...SAMPLE_KEYS].sort(),
		);
		for (const row of rows) {
			expect(row).toMatchObject({ state: "pending", attempt: 0 });
			expect(row.dueAt.getUTCMinutes()).toBe(7);
			expect(row.dueAt.getUTCSeconds()).toBe(0);
		}
		expect(plan?.dueAt.getUTCMinutes()).toBe(7);

		const runAts = startedRunAts();
		expect(runAts).toHaveLength(5);
		for (const runAt of runAts) {
			expect(new Date(runAt).getUTCMinutes()).toBe(7);
		}

		logs = [];
		const again = await sweepOf([ctx.workspaceId]);
		expect(again).toMatchObject({
			channelPlans: 0,
			postRows: 0,
			failedStarts: 0,
		});
		expect(startedRunAts()).toEqual([]);
	});

	it("logs the plan and the counts without a caption", async () => {
		const ctx = await setup();
		await sweepOf([ctx.workspaceId]);
		const planned = parsed().filter((line) => line.msg === "metrics_planned");
		expect(planned).toHaveLength(5);
		expect(planned.find((line) => line.sampleKey === "7d")).toMatchObject({
			workspaceId: ctx.workspaceId,
			postId: ctx.postId,
			channelId: ctx.channel.id,
			platform: "fake",
		});
		const summary = parsed().find((line) => line.msg === "metrics_sweep");
		expect(summary).toMatchObject({
			channelPlans: 1,
			postRows: 4,
			failedStarts: 0,
			failedWorkspaces: 0,
		});
		expect(logs.join("\n")).not.toContain(CAPTION);
	});

	it("reads a published Fake post to four done rows and one follower sample", async () => {
		const ctx = await setup();
		const jobs = [
			await introspectWorkflowInstance(
				workflows.CHANNEL_METRICS_WORKFLOW as Workflow,
				channelMetricsJobId(ctx.channel.id, 0),
			),
			...(await Promise.all(
				SAMPLE_KEYS.map((key) =>
					introspectWorkflowInstance(
						workflows.POST_METRICS_WORKFLOW as Workflow,
						postMetricsJobId(ctx.postId, key, 0),
					),
				),
			)),
		];
		try {
			for (const job of jobs) {
				await job.modify(async (m) => {
					await m.disableSleeps();
					await m.disableRetryDelays();
				});
			}
			await sweepOf([ctx.workspaceId]);
			for (const job of jobs.slice(1)) await job.waitForStatus("complete");
			const rows = await rowsOf(ctx.workspaceId, ctx.postId);
			expect(rows).toHaveLength(4);
			for (const row of rows) expect(row.state).toBe("done");
			await vi.waitFor(async () => {
				const samples = await users.inRequest(() =>
					listChannelSamples(ctx.workspaceId, ctx.channel.id),
				);
				expect(samples).toHaveLength(1);
			});
		} finally {
			for (const job of jobs) await job.dispose();
		}
	}, 30_000);

	it("plans only the keys that are not more than a day late", async () => {
		const ctx = await setup({ age: 5 * DAY });
		await sweepOf([ctx.workspaceId]);
		const rows = await rowsOf(ctx.workspaceId, ctx.postId);
		expect(rows.map((row) => row.sampleKey).sort()).toEqual(["30d", "7d"]);
	});

	it("plans nothing for a Buffer post, a Buffer channel or a workspace under deletion", async () => {
		const ctx = await setup();
		const bufferPost = await publish({
			workspaceId: ctx.workspaceId,
			channelId: ctx.channel.id,
			publishedAt: new Date(Date.now() - 2 * HOUR),
			publishedVia: "buffer",
		});
		const bufferUser = await newWorkspace("bob");
		const buffered = await users.inRequest(() =>
			fakeChannel(bufferUser.workspaceId, { publishVia: "buffer" }),
		);
		const deleting = await newWorkspace("dave");
		const deletingChannel = await users.inRequest(() =>
			fakeChannel(deleting.workspaceId),
		);
		const deletingPost = await publish({
			workspaceId: deleting.workspaceId,
			channelId: deletingChannel.channel.id,
			publishedAt: new Date(Date.now() - 2 * HOUR),
		});
		await users.inRequest(() =>
			getDb().query(
				"UPDATE workspace SET deletion_requested_at = now() WHERE id = $1",
				[deleting.workspaceId],
			),
		);

		await sweepOf([
			ctx.workspaceId,
			bufferUser.workspaceId,
			deleting.workspaceId,
		]);

		expect(await rowsOf(ctx.workspaceId, bufferPost)).toEqual([]);
		expect(await rowsOf(ctx.workspaceId, ctx.postId)).toHaveLength(4);
		expect(
			await users.inRequest(() =>
				getChannelPlan(bufferUser.workspaceId, buffered.channel.id),
			),
		).toBeNull();
		expect(await rowsOf(deleting.workspaceId, deletingPost)).toEqual([]);
		expect(
			await users.inRequest(() =>
				getChannelPlan(deleting.workspaceId, deletingChannel.channel.id),
			),
		).toBeNull();
	});

	it("skips a channel whose adapter has no metrics", async () => {
		const ctx = await setup();
		const noMetrics: typeof getAdapter = (provider, e) => {
			const adapter = getAdapter(provider, e);
			return {
				...adapter,
				capabilities: { ...adapter.capabilities, metrics: false },
			};
		};
		const result = await sweepOf([ctx.workspaceId], { adapterOf: noMetrics });
		expect(result).toMatchObject({ channelPlans: 0, postRows: 0 });
		expect(await rowsOf(ctx.workspaceId, ctx.postId)).toEqual([]);
		expect(
			await users.inRequest(() =>
				getChannelPlan(ctx.workspaceId, ctx.channel.id),
			),
		).toBeNull();
	});

	it("skips a channel whose provider is not configured", async () => {
		const ctx = await setup();
		const unconfigured: typeof getAdapter = (provider, e) => ({
			...getAdapter(provider, e),
			isConfigured: () => false,
		});
		const result = await sweepOf([ctx.workspaceId], {
			adapterOf: unconfigured,
		});
		expect(result).toMatchObject({ channelPlans: 0, postRows: 0 });
	});

	it("plans three keys for a scripted X channel", async () => {
		const ctx = await setup();
		const asX: typeof getAdapter = (provider, e) => ({
			...getAdapter(provider, e),
			platforms: ["x"],
		});
		await sweepOf([ctx.workspaceId], { adapterOf: asX });
		const rows = await rowsOf(ctx.workspaceId, ctx.postId);
		expect(rows.map((row) => row.sampleKey).sort()).toEqual([
			"24h",
			"30d",
			"7d",
		]);
		const planned = parsed().filter((line) => line.msg === "metrics_planned");
		expect(planned.every((line) => line.platform === "x")).toBe(true);
	});

	it("deletes a row whose job did not start and plans it on the next sweep", async () => {
		const ctx = await setup();
		const failed = await sweepOf([ctx.workspaceId], {
			channelType: "no-such-job",
			postType: "no-such-job",
		});
		expect(failed).toMatchObject({
			channelPlans: 0,
			postRows: 0,
			failedStarts: 5,
		});
		expect(await rowsOf(ctx.workspaceId, ctx.postId)).toEqual([]);
		expect(
			await users.inRequest(() =>
				getChannelPlan(ctx.workspaceId, ctx.channel.id),
			),
		).toBeNull();
		const failures = parsed().filter(
			(line) => line.msg === "metrics_start_failed",
		);
		expect(failures).toHaveLength(5);
		expect(failures[0]).toMatchObject({ workspaceId: ctx.workspaceId });

		const retried = await sweepOf([ctx.workspaceId]);
		expect(retried).toMatchObject({
			channelPlans: 1,
			postRows: 4,
			failedStarts: 0,
		});
	});

	it("keeps a row whose job already exists", async () => {
		const ctx = await setup();
		const first = ctx.publishedAt.getTime() + HOUR;
		const dueAt = new Date(
			Math.ceil((first - 7 * 60_000) / HOUR) * HOUR + 7 * 60_000,
		);
		await startJob(
			"post-metrics",
			{
				workspaceId: ctx.workspaceId,
				postId: ctx.postId,
				sampleKey: "1h",
				attempt: 0,
			},
			{ id: postMetricsJobId(ctx.postId, "1h", 0), runAt: dueAt },
		);
		const result = await sweepOf([ctx.workspaceId]);
		expect(result).toMatchObject({ postRows: 4, failedStarts: 0 });
		expect(await rowsOf(ctx.workspaceId, ctx.postId)).toHaveLength(4);
	});

	it("keeps a channel plan whose job already exists", async () => {
		const ctx = await setup();
		await startJob(
			"channel-metrics",
			{ workspaceId: ctx.workspaceId, channelId: ctx.channel.id, attempt: 0 },
			{
				id: channelMetricsJobId(ctx.channel.id, 0),
				runAt: new Date(Date.now() + 2 * HOUR),
			},
		);
		const result = await sweepOf([ctx.workspaceId]);
		expect(result).toMatchObject({ channelPlans: 1, failedStarts: 0 });
		expect(
			await users.inRequest(() =>
				getChannelPlan(ctx.workspaceId, ctx.channel.id),
			),
		).toMatchObject({ state: "pending", attempt: 0 });
	});

	it("goes on with the next workspace when one throws", async () => {
		const alice = await setup();
		const bob = await setup();
		const channelsOf: typeof listChannels = async (workspaceId, opts) => {
			if (workspaceId === alice.workspaceId) throw new Error("boom");
			return listChannels(workspaceId, opts);
		};
		const result = await runMetricsSweep(env, new Date(), {
			channelsOf: async (workspaceId, opts) =>
				[alice.workspaceId, bob.workspaceId].includes(workspaceId)
					? channelsOf(workspaceId, opts)
					: [],
		});
		expect(result).toMatchObject({
			failedWorkspaces: 1,
			channelPlans: 1,
			postRows: 4,
		});
		expect(await rowsOf(alice.workspaceId, alice.postId)).toEqual([]);
		expect(await rowsOf(bob.workspaceId, bob.postId)).toHaveLength(4);
		const failure = parsed().find(
			(line) => line.msg === "metrics_sweep_workspace_failed",
		);
		expect(failure).toMatchObject({ workspaceId: alice.workspaceId });
		expect(logs.join("\n")).not.toContain("boom");
	});
});

/** Each sweep visits every workspace of the shared database, so a test with several sweeps needs room. */
describe("metrics sweep restarts", { timeout: 300_000 }, () => {
	it("restarts a blocked post row and a blocked plan row as the next attempt with a fresh window", async () => {
		const ctx = await setup();
		const now = new Date();
		const dueAt = new Date(now.getTime() - 2 * HOUR);
		await seedPostRows(ctx, { "1h": { state: "blocked", dueAt, attempt: 4 } });
		await seedPlan(ctx, { state: "blocked", dueAt, attempt: 2 });

		const result = await sweepOf([ctx.workspaceId], {}, now);
		expect(result).toMatchObject({
			restarted: 2,
			tooLate: 0,
			channelPlans: 0,
			postRows: 0,
			failedStarts: 0,
		});
		expect(parsed().find((line) => line.msg === "metrics_sweep")).toMatchObject(
			{ restarted: 2, tooLate: 0 },
		);
		expect(
			parsed().filter((line) => line.msg === "metrics_restarted"),
		).toHaveLength(2);

		const row = (await rowsOf(ctx.workspaceId, ctx.postId)).find(
			(r) => r.sampleKey === "1h",
		);
		expect(row).toMatchObject({ state: "pending", reason: null, attempt: 5 });
		expect(row?.dueAt.getTime()).toBe(dueAt.getTime());
		expect(row?.attemptStartedAt.getTime()).toBe(now.getTime());
		const plan = await planOf(ctx);
		expect(plan).toMatchObject({ state: "pending", reason: null, attempt: 3 });
		expect(plan?.dueAt.getTime()).toBe(nextHh07(now).getTime());
		expect(plan?.attemptStartedAt.getTime()).toBe(now.getTime());
		const started = startedRunAts();
		expect(started).toHaveLength(2);
		for (const runAt of started) {
			expect(new Date(runAt).getTime()).toBe(nextHh07(now).getTime());
		}
		await expect(
			workflows.POST_METRICS_WORKFLOW?.get(
				postMetricsJobId(ctx.postId, "1h", 5),
			),
		).resolves.toBeDefined();
	});

	it("runs the restarted instances to done rows", async () => {
		const ctx = await setup();
		const now = new Date();
		const dueAt = new Date(now.getTime() - 2 * HOUR);
		await seedPostRows(ctx, { "1h": { state: "blocked", dueAt, attempt: 4 } });
		await seedPlan(ctx, { state: "blocked", dueAt, attempt: 2 });
		const postJob = await introspectWorkflowInstance(
			workflows.POST_METRICS_WORKFLOW as Workflow,
			postMetricsJobId(ctx.postId, "1h", 5),
		);
		const planJob = await introspectWorkflowInstance(
			workflows.CHANNEL_METRICS_WORKFLOW as Workflow,
			channelMetricsJobId(ctx.channel.id, 3),
		);
		try {
			for (const job of [postJob, planJob]) {
				await job.modify(async (m) => {
					await m.disableSleeps();
					await m.disableRetryDelays();
				});
			}
			const result = await sweepOf([ctx.workspaceId], {}, now);
			expect(result).toMatchObject({ restarted: 2, failedStarts: 0 });
			await postJob.waitForStatus("complete");
			await planJob.waitForStatus("complete");
			expect(
				(await rowsOf(ctx.workspaceId, ctx.postId)).find(
					(r) => r.sampleKey === "1h",
				),
			).toMatchObject({ state: "done", attempt: 5, views: 100 });
			expect(await planOf(ctx)).toMatchObject({
				state: "pending",
				attempt: 4,
			});
			expect(await samplesCount(ctx)).toBe(1);
		} finally {
			await postJob.dispose();
			await planJob.dispose();
		}
	});

	it("puts a row back unchanged when its new job does not start, and restarts it on the next sweep", async () => {
		const ctx = await setup();
		const now = new Date();
		const dueAt = new Date(now.getTime() - 2 * HOUR);
		await seedPostRows(ctx, { "1h": { state: "blocked", dueAt, attempt: 4 } });
		await seedPlan(ctx, { state: "blocked", dueAt, attempt: 2 });
		const rowsBefore = await rowsOf(ctx.workspaceId, ctx.postId);
		const planBefore = await planOf(ctx);

		const failed = await sweepOf(
			[ctx.workspaceId],
			{ channelType: "no-such-job", postType: "no-such-job" },
			now,
		);
		expect(failed).toMatchObject({ restarted: 0, failedStarts: 2 });
		expect(await rowsOf(ctx.workspaceId, ctx.postId)).toEqual(rowsBefore);
		expect(await planOf(ctx)).toEqual(planBefore);
		expect(
			parsed().filter((line) => line.msg === "metrics_start_failed"),
		).toHaveLength(2);

		const retried = await sweepOf([ctx.workspaceId], {}, now);
		expect(retried).toMatchObject({ restarted: 2, failedStarts: 0 });
		expect(await planOf(ctx)).toMatchObject({ state: "pending", attempt: 3 });
	});

	it("ends a blocked row more than seven days past due as skipped / too_late, and restarts one six days past due", async () => {
		const ctx = await setup();
		const now = new Date();
		await seedPostRows(ctx, {
			"1h": { state: "blocked", dueAt: new Date(now.getTime() - 8 * DAY) },
			"24h": { state: "blocked", dueAt: new Date(now.getTime() - 6 * DAY) },
		});
		await seedPlan(ctx);

		const result = await sweepOf([ctx.workspaceId], {}, now);
		expect(result).toMatchObject({ restarted: 1, tooLate: 1, failedStarts: 0 });
		const rows = await rowsOf(ctx.workspaceId, ctx.postId);
		expect(rows.find((r) => r.sampleKey === "1h")).toMatchObject({
			state: "skipped",
			reason: "too_late",
			attempt: 0,
		});
		expect(rows.find((r) => r.sampleKey === "24h")).toMatchObject({
			state: "pending",
			reason: null,
			attempt: 1,
		});
		expect(parsed().find((line) => line.msg === "metrics_sweep")).toMatchObject(
			{ restarted: 1, tooLate: 1 },
		);
		expect(
			parsed().filter((line) => line.msg === "metrics_too_late"),
		).toHaveLength(1);

		const again = await sweepOf([ctx.workspaceId], {}, now);
		expect(again).toMatchObject({ restarted: 0, tooLate: 0 });
	});

	it("restarts a pending row that lost its instance more than seven days ago, once, and leaves newer ones", async () => {
		const ctx = await setup();
		const now = new Date();
		const old = new Date(now.getTime() - 8 * DAY);
		await seedPostRows(ctx, {
			"1h": { state: "pending", dueAt: old },
			"24h": { state: "pending", dueAt: new Date(now.getTime() - 6 * DAY) },
			"7d": {
				state: "pending",
				dueAt: old,
				startedAt: new Date(now.getTime() - DAY),
			},
		});
		await seedPlan(ctx, { state: "pending", dueAt: old, attempt: 7 });

		const first = await sweepOf([ctx.workspaceId], {}, now);
		expect(first).toMatchObject({ restarted: 2, tooLate: 0, failedStarts: 0 });
		const rows = await rowsOf(ctx.workspaceId, ctx.postId);
		expect(rows.find((r) => r.sampleKey === "1h")).toMatchObject({
			state: "pending",
			attempt: 1,
		});
		expect(
			rows.find((r) => r.sampleKey === "1h")?.attemptStartedAt.getTime(),
		).toBe(now.getTime());
		expect(rows.find((r) => r.sampleKey === "24h")).toMatchObject({
			attempt: 0,
		});
		expect(rows.find((r) => r.sampleKey === "7d")).toMatchObject({
			attempt: 0,
		});
		const plan = await planOf(ctx);
		expect(plan).toMatchObject({ state: "pending", attempt: 8 });
		expect(plan?.dueAt.getTime()).toBe(nextHh07(now).getTime());

		const second = await sweepOf([ctx.workspaceId], {}, now);
		expect(second).toMatchObject({ restarted: 0, tooLate: 0 });
		expect(
			(await rowsOf(ctx.workspaceId, ctx.postId)).find(
				(r) => r.sampleKey === "1h",
			),
		).toMatchObject({ attempt: 1 });
		expect(await planOf(ctx)).toMatchObject({ attempt: 8 });
	});

	it("leaves blocked rows of a Buffer channel alone", async () => {
		const ctx = await setup({ publishVia: "buffer" });
		const now = new Date();
		const dueAt = new Date(now.getTime() - 2 * HOUR);
		await seedPostRows(ctx, { "1h": { state: "blocked", dueAt } });
		await seedPlan(ctx, { state: "blocked", dueAt });
		const rowsBefore = await rowsOf(ctx.workspaceId, ctx.postId);
		const planBefore = await planOf(ctx);

		const result = await sweepOf([ctx.workspaceId], {}, now);
		expect(result).toMatchObject({ restarted: 0, tooLate: 0 });
		expect(await rowsOf(ctx.workspaceId, ctx.postId)).toEqual(rowsBefore);
		expect(await planOf(ctx)).toEqual(planBefore);
	});

	it("waits while the account needs a new sign-in, and restarts the rows once it is active again", async () => {
		const ctx = await setup();
		const now = new Date();
		const dueAt = new Date(now.getTime() - 2 * HOUR);
		await seedPostRows(ctx, { "1h": { state: "blocked", dueAt } });
		await seedPlan(ctx, { state: "blocked", dueAt });
		await needsSignIn(ctx, "reconnect_needed");
		const rowsBefore = await rowsOf(ctx.workspaceId, ctx.postId);
		const planBefore = await planOf(ctx);

		const waiting = await sweepOf([ctx.workspaceId], {}, now);
		expect(waiting).toMatchObject({ restarted: 0, tooLate: 0 });
		expect(await rowsOf(ctx.workspaceId, ctx.postId)).toEqual(rowsBefore);
		expect(await planOf(ctx)).toEqual(planBefore);

		await needsSignIn(ctx, "active");
		const resumed = await sweepOf([ctx.workspaceId], {}, now);
		expect(resumed).toMatchObject({ restarted: 2 });
		expect(await planOf(ctx)).toMatchObject({ state: "pending", attempt: 1 });
	});
});
