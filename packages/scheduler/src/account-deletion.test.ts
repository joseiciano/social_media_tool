import { env } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { getJobStatus } from "@app/jobs";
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
import { fakeChannel, profileOf, readyVideo } from "../testing/support";
import {
	CANCEL_BATCH,
	cleanupScheduler,
	summarizeScheduler,
} from "./account-deletion";
import { PUBLISH_POST_JOB_TYPE, publishPostJobId } from "./publish-job";
import { schedulePosts } from "./schedule";

const dbConfig = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};
const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const CAPTION = "a very private caption ad12";

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());

const cancelledLines = () =>
	logs
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line) as Record<string, unknown>)
		.filter((line) => line.msg === "post_cancelled");

const sql = <T>(text: string, params: unknown[] = []) =>
	withStepDb(
		dbConfig,
		async () => (await getDb().query(text, params)).rows as T[],
	);

async function scheduleThree(name: string) {
	const user = await users.create(name);
	const { postIds, channelId } = await users.inRequest(async () => {
		const channels = [
			(await fakeChannel(user.workspaceId)).channel,
			(await fakeChannel(user.workspaceId)).channel,
			(await fakeChannel(user.workspaceId)).channel,
		];
		const result = await schedulePosts(
			{
				workspaceId: user.workspaceId,
				submissionId: crypto.randomUUID(),
				profileId: await profileOf(user.workspaceId),
				videoId: await readyVideo(user.workspaceId),
				caption: CAPTION,
				scheduledAt: new Date(Date.now() + 600_000),
				targets: channels.map((c) => ({
					channelId: c.id,
					options: { visibility: "public" },
				})),
			},
			{ env },
		);
		return { postIds: result.postIds, channelId: channels[0]?.id ?? "" };
	});
	return { user, postIds, channelId };
}

const statusOf = async (postId: string) =>
	(
		await sql<{ status: string }>("SELECT status FROM post WHERE id = $1", [
			postId,
		])
	)[0]?.status;

describe("scheduler account deletion entry", () => {
	it("says how many scheduled posts are cancelled, singular for one, no line for none", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			expect(await summarizeScheduler(alice.workspaceId)).toEqual([]);
		});
		const { channelId } = await scheduleOne(alice.workspaceId);
		await users.inRequest(async () => {
			expect(await summarizeScheduler(alice.workspaceId)).toEqual([
				"1 scheduled post is cancelled and never publishes.",
			]);
		});
		await sql(
			`INSERT INTO post (workspace_id, channel_id, video_name, caption, scheduled_at, submission_id, status, external_post_id)
			SELECT $1, $2, 'clip.mp4', 'x', now() + interval '1 day', gen_random_uuid(), s.status,
				CASE WHEN s.status = 'published' THEN 'ext' END
			FROM unnest(ARRAY['scheduled', 'publishing', 'failed', 'published', 'cancelled']) AS s(status)`,
			[alice.workspaceId, channelId],
		);
		await users.inRequest(async () => {
			expect(await summarizeScheduler(alice.workspaceId)).toEqual([
				"2 scheduled posts are cancelled and never publish.",
			]);
		});
	});

	it("cancels scheduled posts and ends their jobs, leaves a publishing post and other workspaces alone, and is safe to run twice", async () => {
		const mine = await scheduleThree("doomed");
		const other = await scheduleThree("bystander");
		expect(mine.postIds).toHaveLength(3);
		const [publishing, ...cancelThese] = mine.postIds;
		await sql("UPDATE post SET status = 'publishing' WHERE id = $1", [
			publishing,
		]);

		await cleanupScheduler(mine.user.workspaceId);
		for (const id of cancelThese) {
			expect(await statusOf(id)).toBe("cancelled");
			expect(
				(await getJobStatus(PUBLISH_POST_JOB_TYPE, publishPostJobId(id, 1)))
					.status,
			).toBe("terminated");
		}
		expect(await statusOf(publishing ?? "")).toBe("publishing");
		for (const id of other.postIds)
			expect(await statusOf(id)).toBe("scheduled");

		const lines = cancelledLines();
		expect(lines).toHaveLength(2);
		expect(lines[0]).toMatchObject({
			workspaceId: mine.user.workspaceId,
			platform: "fake",
			version: 1,
		});
		expect(logs.join("\n")).not.toContain(CAPTION);

		const before = await sql(
			"SELECT id, status, updated_at FROM post WHERE workspace_id = $1 ORDER BY id",
			[mine.user.workspaceId],
		);
		await cleanupScheduler(mine.user.workspaceId);
		expect(
			await sql(
				"SELECT id, status, updated_at FROM post WHERE workspace_id = $1 ORDER BY id",
				[mine.user.workspaceId],
			),
		).toEqual(before);
	});

	it("cancels more than one batch of posts", async () => {
		const user = await users.create("big");
		const { channelId } = await scheduleOne(user.workspaceId);
		const total = CANCEL_BATCH + 1;
		await sql(
			`INSERT INTO post (workspace_id, channel_id, video_name, caption, scheduled_at, submission_id, status)
			SELECT $1, $2, 'clip.mp4', 'x', now() + interval '1 day', gen_random_uuid(), 'scheduled'
			FROM generate_series(1, $3)`,
			[user.workspaceId, channelId, total - 1],
		);
		await cleanupScheduler(user.workspaceId);
		const rows = await sql<{ status: string; n: number }>(
			"SELECT status, count(*)::int AS n FROM post WHERE workspace_id = $1 GROUP BY status",
			[user.workspaceId],
		);
		expect(rows).toEqual([{ status: "cancelled", n: total }]);
		expect(cancelledLines()).toHaveLength(total);
	}, 60_000);

	it("leaves a post that was claimed before the update", async () => {
		const mine = await scheduleThree("claimed");
		const [first] = mine.postIds;
		await sql("UPDATE post SET status = 'publishing' WHERE id = $1", [first]);
		await cleanupScheduler(mine.user.workspaceId);
		expect(await statusOf(first ?? "")).toBe("publishing");
	});
});

async function scheduleOne(workspaceId: string) {
	return users.inRequest(async () => {
		const { channel } = await fakeChannel(workspaceId);
		const { postIds } = await schedulePosts(
			{
				workspaceId,
				submissionId: crypto.randomUUID(),
				profileId: await profileOf(workspaceId),
				videoId: await readyVideo(workspaceId),
				caption: CAPTION,
				scheduledAt: new Date(Date.now() + 600_000),
				targets: [{ channelId: channel.id, options: { visibility: "public" } }],
			},
			{ env },
		);
		return { channelId: channel.id, postId: postIds[0] ?? "" };
	});
}
