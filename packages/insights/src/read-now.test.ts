import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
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
import { postMetricsJobId } from "./post-metrics-job";
import { ReadNowInput, startReadingNow } from "./read-now";
import {
	getChannelPlan,
	getPostSample,
	insertChannelPlan,
	insertPostSamples,
	listChannelSamples,
} from "./sample-store";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());

const parsed = () =>
	logs
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line) as Record<string, unknown>);

async function setup() {
	const user = await users.create("alice");
	const { channel } = await users.inRequest(() =>
		fakeChannel(user.workspaceId),
	);
	const publishedAt = new Date(Date.now() - 3_600_000);
	const postId = await users.inRequest(async () => {
		const scheduled = await insertPost({
			workspaceId: user.workspaceId,
			channelId: channel.id,
			videoId: null,
			videoName: "clip.mp4",
			caption: "a private caption",
			options: {},
			scheduledAt: new Date(Date.now() - 1000),
			submissionId: crypto.randomUUID(),
		});
		const claimed = await claimPost({
			workspaceId: user.workspaceId,
			postId: scheduled.id,
			version: scheduled.version,
		});
		const post = await markPublished({
			workspaceId: user.workspaceId,
			postId: scheduled.id,
			version: claimed?.version ?? scheduled.version,
			externalPostId: `fake-post-${crypto.randomUUID().slice(0, 8)}`,
			externalUrl: null,
			publishedVia: "api",
			now: publishedAt,
		});
		return post.id;
	});
	await users.inRequest(() =>
		insertPostSamples({
			workspaceId: user.workspaceId,
			postId,
			channelId: channel.id,
			externalPostId: "fake-post-x",
			publishedAt,
			samples: [{ sampleKey: "1h", dueAt: new Date(Date.now() + 3_600_000) }],
		}),
	);
	return { workspaceId: user.workspaceId, channelId: channel.id, postId };
}

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean) {
	let value = await read();
	for (let i = 0; i < 60 && !done(value); i++) {
		await new Promise((resolve) => setTimeout(resolve, 500));
		value = await read();
	}
	return value;
}

describe("startReadingNow", () => {
	it("takes a pending post row to the next attempt and runs it with no wait", async () => {
		const ctx = await setup();
		const result = await users.inRequest(() =>
			startReadingNow(ctx.workspaceId, { postId: ctx.postId, sampleKey: "1h" }),
		);
		expect(result).toEqual({ jobId: postMetricsJobId(ctx.postId, "1h", 1) });
		const started = parsed().find(
			(line) => line.msg === "job_started" && line.jobId === result?.jobId,
		);
		expect(started).toBeDefined();
		expect(started?.runAt).toBeUndefined();
		const row = await until(
			() =>
				users.inRequest(() => getPostSample(ctx.workspaceId, ctx.postId, "1h")),
			(r) => r?.state === "done",
		);
		expect(row).toMatchObject({ state: "done", attempt: 1 });
		expect(row?.views).not.toBeNull();
	});

	it("answers null for a row that is not pending, missing, or in another workspace", async () => {
		const ctx = await setup();
		const other = await setup();
		await users.inRequest(() =>
			getDb().query(
				"UPDATE post_metric_sample SET state = 'skipped', reason = 'unavailable' WHERE post_id = $1",
				[ctx.postId],
			),
		);
		const post = { postId: ctx.postId, sampleKey: "1h" } as const;
		expect(
			await users.inRequest(() => startReadingNow(ctx.workspaceId, post)),
		).toBeNull();
		expect(
			await users.inRequest(() =>
				startReadingNow(ctx.workspaceId, {
					postId: ctx.postId,
					sampleKey: "7d",
				}),
			),
		).toBeNull();
		expect(
			await users.inRequest(() =>
				startReadingNow(other.workspaceId, {
					postId: ctx.postId,
					sampleKey: "1h",
				}),
			),
		).toBeNull();
		expect(
			await users.inRequest(() =>
				startReadingNow(ctx.workspaceId, { channelId: crypto.randomUUID() }),
			),
		).toBeNull();
	});

	it("takes a pending follower plan to the next attempt and writes the day's sample", async () => {
		const ctx = await setup();
		await users.inRequest(() =>
			insertChannelPlan({
				workspaceId: ctx.workspaceId,
				channelId: ctx.channelId,
				dueAt: new Date(Date.now() + 3_600_000),
			}),
		);
		const result = await users.inRequest(() =>
			startReadingNow(ctx.workspaceId, { channelId: ctx.channelId }),
		);
		expect(result?.jobId).toContain(`-${ctx.channelId}-1`);
		const samples = await until(
			() =>
				users.inRequest(() =>
					listChannelSamples(ctx.workspaceId, ctx.channelId),
				),
			(list) => list.length > 0,
		);
		expect(samples).toHaveLength(1);
		const plan = await users.inRequest(() =>
			getChannelPlan(ctx.workspaceId, ctx.channelId),
		);
		expect(plan?.attempt).toBeGreaterThanOrEqual(1);
	});

	it("refuses input that carries a workspace id or an unknown shape", () => {
		expect(
			ReadNowInput.safeParse({
				channelId: crypto.randomUUID(),
				workspaceId: crypto.randomUUID(),
			}).success,
		).toBe(false);
		expect(
			ReadNowInput.safeParse({ postId: crypto.randomUUID(), sampleKey: "2h" })
				.success,
		).toBe(false);
		expect(ReadNowInput.safeParse({}).success).toBe(false);
	});
});
