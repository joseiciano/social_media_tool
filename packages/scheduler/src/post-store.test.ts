import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { fakeChannel, readyVideo } from "../testing/support";
import { PostChangedError } from "./errors";
import {
	cancelPostRow,
	claimPost,
	getPost,
	insertPost,
	isPostCurrent,
	markPublished,
} from "./post-store";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

async function newPost(workspaceId: string) {
	const { channel } = await fakeChannel(workspaceId);
	const videoId = await readyVideo(workspaceId);
	return insertPost({
		workspaceId,
		channelId: channel.id,
		videoId,
		videoName: "clip.mp4",
		caption: "hello",
		options: { visibility: "public" },
		scheduledAt: new Date(Date.now() - 1000),
		submissionId: crypto.randomUUID(),
	});
}

describe("post store", () => {
	it("inserts a scheduled post at version 1 with its own idempotency key", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const post = await newPost(alice.workspaceId);
			expect(post).toMatchObject({
				status: "scheduled",
				version: 1,
				attempts: 0,
				options: { visibility: "public" },
			});
			expect(post.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
		});
	});

	it("reports a guarded change on the wrong status or version as a lost race", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const post = await newPost(alice.workspaceId);
			const ids = { workspaceId: alice.workspaceId, postId: post.id };
			await expect(
				markPublished({
					...ids,
					version: 1,
					externalPostId: "x",
					externalUrl: null,
					publishedVia: "api",
				}),
			).rejects.toBeInstanceOf(PostChangedError);
			await expect(
				cancelPostRow({ ...ids, version: 2 }),
			).rejects.toBeInstanceOf(PostChangedError);
			expect(await claimPost({ ...ids, version: 2 })).toBeNull();
			expect((await getPost(alice.workspaceId, post.id))?.status).toBe(
				"scheduled",
			);
			await cancelPostRow(ids);
			await expect(cancelPostRow(ids)).rejects.toBeInstanceOf(PostChangedError);
			expect(await claimPost({ ...ids, version: 1 })).toBeNull();
			expect(await isPostCurrent(alice.workspaceId, post.id, 1)).toBe(false);
		});
	});

	it("keeps attempts at 1 when a post is claimed twice", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const post = await newPost(alice.workspaceId);
			const input = {
				workspaceId: alice.workspaceId,
				postId: post.id,
				version: 1,
			};
			expect((await claimPost(input))?.attempts).toBe(1);
			expect((await claimPost(input))?.attempts).toBe(1);
			expect((await getPost(alice.workspaceId, post.id))?.status).toBe(
				"publishing",
			);
		});
	});

	it("marks a publishing post published with the platform's id and link", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const post = await newPost(alice.workspaceId);
			const ids = { workspaceId: alice.workspaceId, postId: post.id };
			await claimPost({ ...ids, version: 1 });
			const done = await markPublished({
				...ids,
				version: 1,
				externalPostId: "ext-1",
				externalUrl: "https://example.test/1",
				publishedVia: "api",
			});
			expect(done).toMatchObject({
				status: "published",
				externalPostId: "ext-1",
				externalUrl: "https://example.test/1",
			});
			expect(done.publishedAt).toBeInstanceOf(Date);
		});
	});

	it("never shows or changes a post of another workspace", async () => {
		const { alice, bob } = await users.pair();
		await users.inRequest(async () => {
			const post = await newPost(alice.workspaceId);
			const ids = { workspaceId: bob.workspaceId, postId: post.id };
			expect(await getPost(bob.workspaceId, post.id)).toBeNull();
			expect(await claimPost({ ...ids, version: 1 })).toBeNull();
			expect(await isPostCurrent(bob.workspaceId, post.id, 1)).toBe(false);
			await expect(cancelPostRow(ids)).rejects.toBeInstanceOf(PostChangedError);
			expect((await getPost(alice.workspaceId, post.id))?.status).toBe(
				"scheduled",
			);
		});
	});

	it("enforces the table's own rules", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const post = await newPost(alice.workspaceId);
			await expect(
				getDb().query("UPDATE post SET status = 'published' WHERE id = $1", [
					post.id,
				]),
			).rejects.toMatchObject({ code: "23514" });
			await expect(
				insertPost({
					workspaceId: alice.workspaceId,
					channelId: post.channelId,
					videoId: post.videoId,
					videoName: "clip.mp4",
					caption: "again",
					options: {},
					scheduledAt: new Date(),
					submissionId: post.submissionId,
				}),
			).rejects.toMatchObject({ code: "23505" });
			await getDb().query("DELETE FROM video WHERE id = $1", [post.videoId]);
			const kept = await getPost(alice.workspaceId, post.id);
			expect(kept?.videoId).toBeNull();
			expect(kept?.videoName).toBe("clip.mp4");
		});
	});
});
