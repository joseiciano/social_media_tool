import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import {
	clearVideoUsage,
	countVideoUsage,
	deleteVideo,
	VideoInUseError,
} from "@app/media";
import { createTestUsers } from "@app/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeChannel, profileOf, readyVideo } from "../testing/support";
import { cancelPost } from "./cancel-post";
import { claimPost, markPublished } from "./post-store";
import { listPublishedPosts } from "./published-posts";
import { schedulePosts } from "./schedule";
import "./register-video-usage";
import { registerVideoUsage } from "@app/media";
import { activePostsByVideo, queuedPostsByChannel } from "./registrations";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

beforeEach(() => {
	registerVideoUsage({
		name: "scheduler",
		countActivePosts: activePostsByVideo,
	});
});
afterEach(() => {
	clearVideoUsage();
});

const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000);

async function post(
	workspaceId: string,
	channelId: string,
	videoId: string,
	minutes = 10,
) {
	const { postIds } = await schedulePosts(
		{
			workspaceId,
			submissionId: crypto.randomUUID(),
			profileId: await profileOf(workspaceId),
			videoId,
			caption: "c",
			scheduledAt: inMinutes(minutes),
			targets: [{ channelId, options: { visibility: "public" } }],
		},
		{ env },
	);
	return postIds[0] ?? "";
}

describe("queued posts and video usage", () => {
	it("counts scheduled and publishing posts per channel and per video, never finished ones", async () => {
		const user = await users.create("qa");
		await users.inRequest(async () => {
			const a = (await fakeChannel(user.workspaceId)).channel.id;
			const b = (await fakeChannel(user.workspaceId)).channel.id;
			const v1 = await readyVideo(user.workspaceId);
			const v2 = await readyVideo(user.workspaceId);
			const p1 = await post(user.workspaceId, a, v1);
			const p2 = await post(user.workspaceId, a, v1, 20);
			const p3 = await post(user.workspaceId, b, v2);
			expect(
				(await queuedPostsByChannel(user.workspaceId, [a, b])).get(a),
			).toBe(2);
			expect(
				(await activePostsByVideo(user.workspaceId, [v1, v2])).get(v1),
			).toBe(2);
			await claimPost({
				workspaceId: user.workspaceId,
				postId: p3,
				version: 1,
			});
			expect((await activePostsByVideo(user.workspaceId, [v2])).get(v2)).toBe(
				1,
			);
			expect((await queuedPostsByChannel(user.workspaceId, [b])).get(b)).toBe(
				1,
			);
			await markPublished({
				workspaceId: user.workspaceId,
				postId: p3,
				version: 1,
				externalPostId: "x1",
				externalUrl: null,
				publishedVia: "api",
			});
			await cancelPost({ workspaceId: user.workspaceId, postId: p2 });
			expect(
				(await queuedPostsByChannel(user.workspaceId, [a, b])).get(b),
			).toBeUndefined();
			expect(
				(await queuedPostsByChannel(user.workspaceId, [a, b])).get(a),
			).toBe(1);
			expect((await countVideoUsage(user.workspaceId, [v1, v2])).get(v2)).toBe(
				0,
			);
			expect(p1).not.toBe("");
		});
	});

	it("does not count another workspace's posts or accept bad ids", async () => {
		const alice = await users.create("qb");
		const bob = await users.create("qc");
		const ids = await users.inRequest(async () => {
			const c = (await fakeChannel(alice.workspaceId)).channel.id;
			const v = await readyVideo(alice.workspaceId);
			await post(alice.workspaceId, c, v);
			return { c, v };
		});
		await users.inRequest(async () => {
			expect((await queuedPostsByChannel(bob.workspaceId, [ids.c])).size).toBe(
				0,
			);
			expect((await activePostsByVideo(bob.workspaceId, [ids.v])).size).toBe(0);
			expect((await activePostsByVideo(bob.workspaceId, ["nope"])).size).toBe(
				0,
			);
		});
	});

	it("blocks deleteVideo while a post uses the video, and allows it after cancel", async () => {
		const user = await users.create("qd");
		await users.inRequest(async () => {
			const c = (await fakeChannel(user.workspaceId)).channel.id;
			const v = await readyVideo(user.workspaceId);
			const p = await post(user.workspaceId, c, v);
			const error = await deleteVideo({
				env,
				workspaceId: user.workspaceId,
				videoId: v,
			}).catch((thrown: unknown) => thrown);
			expect(error).toBeInstanceOf(VideoInUseError);
			expect((error as VideoInUseError).postCount).toBe(1);
			expect((error as Error).message).toBe(
				"Scheduled posts use this video. Remove them first.",
			);
			await cancelPost({ workspaceId: user.workspaceId, postId: p });
			await deleteVideo({ env, workspaceId: user.workspaceId, videoId: v });
		});
	});
});

describe("listPublishedPosts", () => {
	it("returns published posts newest first, with the channel and since filters", async () => {
		const user = await users.create("qe");
		const other = await users.create("qf");
		await users.inRequest(async () => {
			const a = (await fakeChannel(user.workspaceId)).channel.id;
			const b = (await fakeChannel(user.workspaceId)).channel.id;
			const v = await readyVideo(user.workspaceId);
			const publish = async (channel: string, at: Date, ext: string) => {
				const id = await post(user.workspaceId, channel, v);
				await claimPost({
					workspaceId: user.workspaceId,
					postId: id,
					version: 1,
				});
				await markPublished({
					workspaceId: user.workspaceId,
					postId: id,
					version: 1,
					externalPostId: ext,
					externalUrl: `https://example.test/${ext}`,
					publishedVia: "api",
					now: at,
				});
				return id;
			};
			const old = await publish(a, new Date("2026-01-01T00:00:00Z"), "old");
			const mid = await publish(a, new Date("2026-02-01T00:00:00Z"), "mid");
			const onB = await publish(b, new Date("2026-03-01T00:00:00Z"), "onb");
			await post(user.workspaceId, a, v, 30);

			const all = await listPublishedPosts({ workspaceId: user.workspaceId });
			expect(all.map((p) => p.postId)).toEqual([onB, mid, old]);
			expect(all[1]).toEqual({
				postId: mid,
				channelId: a,
				externalPostId: "mid",
				externalUrl: "https://example.test/mid",
				publishedAt: new Date("2026-02-01T00:00:00Z"),
				caption: "c",
				publishedVia: "api",
			});
			const onA = await listPublishedPosts({
				workspaceId: user.workspaceId,
				channelId: a,
			});
			expect(onA.map((p) => p.postId)).toEqual([mid, old]);
			const since = await listPublishedPosts({
				workspaceId: user.workspaceId,
				since: new Date("2026-02-01T00:00:00Z"),
			});
			expect(since.map((p) => p.postId)).toEqual([onB, mid]);
			expect(
				await listPublishedPosts({ workspaceId: other.workspaceId }),
			).toEqual([]);
			expect(
				await listPublishedPosts({
					workspaceId: other.workspaceId,
					channelId: a,
				}),
			).toEqual([]);
		});
	});
});

describe("delete versus schedule race", () => {
	it("never leaves a post with no video", async () => {
		const user = await users.create("qg");
		const channel = await users.inRequest(
			async () => (await fakeChannel(user.workspaceId)).channel.id,
		);
		const outcomes = { postMade: 0, videoDeleted: 0 };
		for (let i = 0; i < 12; i++) {
			const video = await users.inRequest(() => readyVideo(user.workspaceId));
			const [scheduleResult, deleteResult] = await Promise.allSettled([
				users.inRequest(() => post(user.workspaceId, channel, video)),
				users.inRequest(() =>
					deleteVideo({ env, workspaceId: user.workspaceId, videoId: video }),
				),
			]);
			await users.inRequest(async () => {
				const rows = await getDb().query(
					"SELECT (SELECT count(*) FROM post WHERE video_name <> '' AND video_id = $1) AS posts, (SELECT count(*) FROM video WHERE id = $1) AS videos",
					[video],
				);
				const posts = Number(rows.rows[0]?.posts);
				const videos = Number(rows.rows[0]?.videos);
				expect(posts === 0 || videos === 1).toBe(true);
				if (scheduleResult.status === "fulfilled") {
					expect(deleteResult.status).toBe("rejected");
					expect(videos).toBe(1);
					outcomes.postMade++;
				} else {
					expect(deleteResult.status).toBe("fulfilled");
					expect(posts).toBe(0);
					outcomes.videoDeleted++;
				}
			});
		}
		expect(outcomes.postMade + outcomes.videoDeleted).toBe(12);
	}, 60_000);
});
