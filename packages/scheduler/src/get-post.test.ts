import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { getJobStatus, startJob } from "@app/jobs";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { fakeChannel, readyVideo } from "../testing/support";
import { getPostDetails } from "./get-post";
import { insertPost, type PostStatus } from "./post-store";
import { PUBLISH_POST_JOB_TYPE, publishPostJobId } from "./publish-job";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

async function addPost(
	workspaceId: string,
	channelId: string,
	status: PostStatus,
) {
	const post = await insertPost({
		workspaceId,
		channelId,
		videoId: null,
		videoName: "clip.mp4",
		caption: "Pasta tonight",
		options: {},
		scheduledAt: new Date(Date.now() + 3_600_000),
		submissionId: crypto.randomUUID(),
	});
	await getDb().query(
		`UPDATE post SET status = $2, attempts = 2,
			error_kind = CASE WHEN $2 = 'failed' THEN 'permanent' END,
			error_message = CASE WHEN $2 = 'failed' THEN 'Fake refused the post.' END,
			external_post_id = CASE WHEN $2 = 'published' THEN 'ext-1' END,
			external_url = CASE WHEN $2 = 'published' THEN 'https://example.com/p/1' END,
			published_at = CASE WHEN $2 = 'published' THEN now() END
		WHERE id = $1`,
		[post.id, status],
	);
	return post;
}

describe("getPostDetails", () => {
	it("returns each status with its account, profile, video copy and job", async () => {
		const user = await users.create("details-a");
		const found = await users.inRequest(async () => {
			const { channel } = await fakeChannel(user.workspaceId);
			const out: Record<
				string,
				Awaited<ReturnType<typeof getPostDetails>>
			> = {};
			for (const status of [
				"scheduled",
				"published",
				"failed",
				"cancelled",
			] as const) {
				const post = await addPost(user.workspaceId, channel.id, status);
				out[status] = await getPostDetails(user.workspaceId, post.id);
			}
			return out;
		});
		expect(found.scheduled).toMatchObject({
			status: "scheduled",
			caption: "Pasta tonight",
			videoName: "clip.mp4",
			videoDeleted: true,
			attempts: 2,
			externalUrl: null,
			account: { platform: "fake", publishVia: "api", signIn: "active" },
			job: { status: "not_found" },
		});
		expect(found.scheduled?.job.id).toBe(
			publishPostJobId(found.scheduled?.id ?? "", 1),
		);
		expect(found.published).toMatchObject({
			status: "published",
			externalUrl: "https://example.com/p/1",
		});
		expect(found.published?.publishedAt).toEqual(expect.any(String));
		expect(found.failed).toMatchObject({
			status: "failed",
			errorMessage: "Fake refused the post.",
		});
		expect(found.cancelled?.status).toBe("cancelled");
		expect(JSON.stringify(found)).not.toContain('error":');
	});

	it("reports the job status of a started instance (Miniflare shows a sleeping instance as running)", async () => {
		const user = await users.create("details-b");
		const details = await users.inRequest(async () => {
			const { channel } = await fakeChannel(user.workspaceId);
			const post = await addPost(user.workspaceId, channel.id, "scheduled");
			await startJob(
				PUBLISH_POST_JOB_TYPE,
				{ workspaceId: user.workspaceId, postId: post.id, version: 1 },
				{
					id: publishPostJobId(post.id, 1),
					runAt: new Date(Date.now() + 3_600_000),
				},
			);
			return getPostDetails(user.workspaceId, post.id);
		});
		const direct = await getJobStatus(
			PUBLISH_POST_JOB_TYPE,
			details?.job.id ?? "",
		);
		expect(direct.status).not.toBe("not_found");
		expect(details?.job.status).toBe(direct.status);
	});

	it("reads video name and length from the video row", async () => {
		const user = await users.create("details-c");
		const details = await users.inRequest(async () => {
			const { channel } = await fakeChannel(user.workspaceId);
			const post = await addPost(user.workspaceId, channel.id, "scheduled");
			const videoId = await readyVideo(user.workspaceId);
			await getDb().query("UPDATE post SET video_id = $2 WHERE id = $1", [
				post.id,
				videoId,
			]);
			return getPostDetails(user.workspaceId, post.id);
		});
		expect(details).toMatchObject({
			videoDeleted: false,
			videoDurationSeconds: expect.closeTo(4, 0),
		});
	});

	it("returns null for a post of another workspace, a missing post or a bad id", async () => {
		const alice = await users.create("details-d");
		const bob = await users.create("details-e");
		const result = await users.inRequest(async () => {
			const { channel } = await fakeChannel(alice.workspaceId);
			const post = await addPost(alice.workspaceId, channel.id, "scheduled");
			return {
				other: await getPostDetails(bob.workspaceId, post.id),
				missing: await getPostDetails(alice.workspaceId, crypto.randomUUID()),
				bad: await getPostDetails(alice.workspaceId, "nope"),
			};
		});
		expect(result).toEqual({ other: null, missing: null, bad: null });
	});

	it("marks a publishing post whose job is gone as failed", async () => {
		const user = await users.create("details-f");
		const details = await users.inRequest(async () => {
			const { channel } = await fakeChannel(user.workspaceId);
			const post = await addPost(user.workspaceId, channel.id, "publishing");
			return getPostDetails(user.workspaceId, post.id);
		});
		expect(details).toMatchObject({
			status: "failed",
			errorKind: "stopped",
		});
	});
});
