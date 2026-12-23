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
	listChannelSamples,
	listPostSamples,
} from "./sample-store";
import { runMetricsSweep, type SweepOptions } from "./sweep";
import { SAMPLE_KEYS } from "./sync-plan";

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

async function setup(options: { age?: number } = {}) {
	const user = await newWorkspace("alice");
	const { channel } = await users.inRequest(() =>
		fakeChannel(user.workspaceId),
	);
	const publishedAt = new Date(Date.now() - (options.age ?? 3 * HOUR));
	const postId = await publish({
		workspaceId: user.workspaceId,
		channelId: channel.id,
		publishedAt,
	});
	return { workspaceId: user.workspaceId, channel, postId, publishedAt };
}

const rowsOf = (workspaceId: string, postId: string) =>
	users.inRequest(() => listPostSamples(workspaceId, postId));

const startedRunAts = () =>
	parsed()
		.filter((line) => line.msg === "job_started")
		.map((line) => String(line.runAt));

describe("metrics sweep", () => {
	it("plans an account chain and four readings for a new post, and a second sweep plans nothing", async () => {
		const ctx = await setup();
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
