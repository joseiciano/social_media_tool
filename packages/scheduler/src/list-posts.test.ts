import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { startJob } from "@app/jobs";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { fakeChannel, profileOf } from "../testing/support";
import { listPosts } from "./list-posts";
import { insertPost, type PostStatus } from "./post-store";
import { PUBLISH_POST_JOB_TYPE, publishPostJobId } from "./publish-job";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const DAY = 86_400_000;
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY);

async function setup(name = "alice") {
	const user = await users.create(name);
	return users.inRequest(async () => {
		const first = await fakeChannel(user.workspaceId);
		const second = await fakeChannel(user.workspaceId);
		const firstProfile = await profileOf(user.workspaceId);
		const made = await getDb().query<{ id: string }>(
			"INSERT INTO profile (workspace_id, name, color) VALUES ($1, 'Cooking', 'violet') RETURNING id",
			[user.workspaceId],
		);
		const secondProfile = String(made.rows[0]?.id);
		await getDb().query(
			"UPDATE channel SET profile_id = $2 WHERE id = $1 AND workspace_id = $3",
			[second.channel.id, secondProfile, user.workspaceId],
		);
		return {
			workspaceId: user.workspaceId,
			firstChannel: first.channel,
			secondChannel: second.channel,
			firstProfile,
			secondProfile,
			credentialOfFirst: first.credentialId,
		};
	});
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function addPost(
	ctx: Ctx,
	channelId: string,
	status: PostStatus,
	scheduledAt: Date,
	patch: { caption?: string; errorMessage?: string } = {},
) {
	const post = await insertPost({
		workspaceId: ctx.workspaceId,
		channelId,
		videoId: null,
		videoName: "clip.mp4",
		caption: patch.caption ?? `caption ${crypto.randomUUID().slice(0, 4)}`,
		options: {},
		scheduledAt,
		submissionId: crypto.randomUUID(),
	});
	if (status === "scheduled") return post;
	await getDb().query(
		`UPDATE post SET status = $2, error_message = $3,
			error_kind = CASE WHEN $2 = 'failed' THEN 'permanent' END,
			external_post_id = CASE WHEN $2 = 'published' THEN 'ext-1' END,
			published_at = CASE WHEN $2 = 'published' THEN now() END
		WHERE id = $1`,
		[post.id, status, patch.errorMessage ?? null],
	);
	return post;
}

describe("listPosts", () => {
	it("lists every open post and the published and cancelled posts of the last 14 days, ordered by time", async () => {
		const ctx = await setup();
		const result = await users.inRequest(async () => {
			const late = await addPost(
				ctx,
				ctx.firstChannel.id,
				"scheduled",
				daysFromNow(3),
			);
			const early = await addPost(
				ctx,
				ctx.firstChannel.id,
				"scheduled",
				daysFromNow(1),
			);
			const failed = await addPost(
				ctx,
				ctx.firstChannel.id,
				"failed",
				daysFromNow(-60),
				{ errorMessage: "Fake refused the post." },
			);
			const publishing = await addPost(
				ctx,
				ctx.firstChannel.id,
				"scheduled",
				daysFromNow(0.5),
			);
			await startJob(
				PUBLISH_POST_JOB_TYPE,
				{
					workspaceId: ctx.workspaceId,
					postId: publishing.id,
					version: publishing.version,
				},
				{
					id: publishPostJobId(publishing.id, publishing.version),
					runAt: publishing.scheduledAt,
				},
			);
			await getDb().query(
				"UPDATE post SET status = 'publishing' WHERE id = $1",
				[publishing.id],
			);
			const recent = await addPost(
				ctx,
				ctx.firstChannel.id,
				"published",
				daysFromNow(-13),
			);
			const edge = await addPost(
				ctx,
				ctx.firstChannel.id,
				"cancelled",
				daysFromNow(-15),
			);
			const listed = await listPosts({ workspaceId: ctx.workspaceId });
			return { listed, late, early, failed, publishing, recent, edge };
		});
		const { listed } = result;
		expect(listed.posts.map((post) => post.id)).toEqual([
			result.failed.id,
			result.recent.id,
			result.publishing.id,
			result.early.id,
			result.late.id,
		]);
		expect(listed.posts[0]).toMatchObject({
			status: "failed",
			errorMessage: "Fake refused the post.",
			videoName: "clip.mp4",
			account: { platform: "fake", publishVia: "api", signIn: "active" },
			profile: { id: ctx.firstProfile, color: expect.any(String) },
		});
		expect(listed.counts).toEqual({
			all: 5,
			scheduled: 2,
			failed: 1,
			published: 1,
		});
		expect(listed.older).toBe(1);
		expect(listed.total).toBe(6);
		expect(listed.scheduledAccounts).toBe(1);
		expect(listed.active).toBe(true);
	});

	it("reads a publishing post whose job ended as failed", async () => {
		const ctx = await setup();
		const listed = await users.inRequest(async () => {
			await addPost(ctx, ctx.firstChannel.id, "publishing", daysFromNow(0));
			return listPosts({ workspaceId: ctx.workspaceId });
		});
		expect(listed.posts).toHaveLength(1);
		expect(listed.posts[0]).toMatchObject({
			status: "failed",
			errorMessage: expect.stringContaining("Publishing stopped"),
		});
		expect(listed.counts).toEqual({
			all: 1,
			scheduled: 0,
			failed: 1,
			published: 0,
		});
	});

	it("is active only while a post publishes or is due within a minute, on any tab", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await addPost(ctx, ctx.firstChannel.id, "scheduled", daysFromNow(1));
			await addPost(ctx, ctx.firstChannel.id, "published", daysFromNow(-1));
			expect((await listPosts({ workspaceId: ctx.workspaceId })).active).toBe(
				false,
			);
			await addPost(
				ctx,
				ctx.firstChannel.id,
				"scheduled",
				new Date(Date.now() + 30_000),
			);
			for (const status of ["all", "failed", "published"] as const) {
				const listed = await listPosts({
					workspaceId: ctx.workspaceId,
					status,
				});
				expect(listed.active).toBe(true);
			}
		});
	});

	it("marks a stuck publishing post even when the tab does not list it", async () => {
		const ctx = await setup();
		const listed = await users.inRequest(async () => {
			await addPost(ctx, ctx.firstChannel.id, "publishing", daysFromNow(0));
			return listPosts({ workspaceId: ctx.workspaceId, status: "failed" });
		});
		expect(listed.counts.failed).toBe(1);
		expect(listed.posts).toHaveLength(1);
	});

	it("shows publishing and cancelled posts under All only", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await addPost(ctx, ctx.firstChannel.id, "cancelled", daysFromNow(-1));
			await addPost(ctx, ctx.firstChannel.id, "scheduled", daysFromNow(1));
			await addPost(ctx, ctx.firstChannel.id, "published", daysFromNow(-1));
			const all = await listPosts({ workspaceId: ctx.workspaceId });
			expect(all.posts.map((p) => p.status).sort()).toEqual([
				"cancelled",
				"published",
				"scheduled",
			]);
			for (const status of ["scheduled", "published"] as const) {
				const one = await listPosts({ workspaceId: ctx.workspaceId, status });
				expect(one.posts.map((p) => p.status)).toEqual([status]);
				expect(one.counts.all).toBe(3);
			}
			const failed = await listPosts({
				workspaceId: ctx.workspaceId,
				status: "failed",
			});
			expect(failed.posts).toEqual([]);
		});
	});

	it("widens the window with since and counts older posts under the filter", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await addPost(ctx, ctx.firstChannel.id, "published", daysFromNow(-13));
			await addPost(ctx, ctx.firstChannel.id, "published", daysFromNow(-15));
			await addPost(ctx, ctx.firstChannel.id, "cancelled", daysFromNow(-30));
			const base = await listPosts({ workspaceId: ctx.workspaceId });
			expect(base.posts).toHaveLength(1);
			expect(base.older).toBe(2);
			const wider = await listPosts({
				workspaceId: ctx.workspaceId,
				since: 28,
			});
			expect(wider.posts).toHaveLength(2);
			expect(wider.counts.published).toBe(2);
			expect(wider.older).toBe(1);
			const published = await listPosts({
				workspaceId: ctx.workspaceId,
				status: "published",
			});
			expect(published.older).toBe(1);
			const widest = await listPosts({
				workspaceId: ctx.workspaceId,
				since: 364,
			});
			expect(widest.posts).toHaveLength(3);
			expect(widest.older).toBe(0);
		});
	});

	it("rejects a since that is not a step of 14 days up to 365", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			for (const since of [0, 7, 15, 378, 14.5]) {
				await expect(
					listPosts({ workspaceId: ctx.workspaceId, since }),
				).rejects.toThrow();
			}
		});
	});

	it("filters by the profile of the account as it is now, so a moved account moves its posts", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const mine = await addPost(
				ctx,
				ctx.firstChannel.id,
				"scheduled",
				daysFromNow(1),
			);
			const other = await addPost(
				ctx,
				ctx.secondChannel.id,
				"scheduled",
				daysFromNow(2),
			);
			const first = await listPosts({
				workspaceId: ctx.workspaceId,
				profile: ctx.firstProfile,
			});
			expect(first.posts.map((p) => p.id)).toEqual([mine.id]);
			expect(first.counts.all).toBe(1);
			const second = await listPosts({
				workspaceId: ctx.workspaceId,
				profile: ctx.secondProfile,
			});
			expect(second.posts.map((p) => p.id)).toEqual([other.id]);
			expect(second.posts[0]?.profile).toMatchObject({
				name: "Cooking",
				color: "violet",
			});
			await getDb().query(
				"UPDATE channel SET profile_id = $2 WHERE id = $1 AND workspace_id = $3",
				[ctx.firstChannel.id, ctx.secondProfile, ctx.workspaceId],
			);
			const moved = await listPosts({
				workspaceId: ctx.workspaceId,
				profile: ctx.secondProfile,
			});
			expect(moved.posts.map((p) => p.id)).toEqual([mine.id, other.id]);
			const left = await listPosts({
				workspaceId: ctx.workspaceId,
				profile: ctx.firstProfile,
			});
			expect(left.posts).toEqual([]);
			expect(left.total).toBe(0);
		});
	});

	it("reports the sign-in state of the account and its Buffer route", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const buffered = await fakeChannel(ctx.workspaceId, {
				publishVia: "buffer",
			});
			await addPost(ctx, ctx.firstChannel.id, "scheduled", daysFromNow(1));
			await addPost(ctx, buffered.channel.id, "scheduled", daysFromNow(2));
			await getDb().query(
				"UPDATE provider_credential SET status = 'reconnect_needed' WHERE id = $1",
				[ctx.credentialOfFirst],
			);
			const listed = await listPosts({ workspaceId: ctx.workspaceId });
			expect(listed.posts.map((post) => post.account)).toMatchObject([
				{ signIn: "reconnect_needed", publishVia: "api" },
				{ signIn: "active", publishVia: "buffer" },
			]);
		});
	});

	it("never shows another workspace's posts, even with its profile id", async () => {
		const alice = await setup("alice");
		const bob = await setup("bob");
		await users.inRequest(async () => {
			await addPost(alice, alice.firstChannel.id, "scheduled", daysFromNow(1));
			const mine = await listPosts({ workspaceId: bob.workspaceId });
			expect(mine.posts).toEqual([]);
			expect(mine.total).toBe(0);
			const probe = await listPosts({
				workspaceId: bob.workspaceId,
				profile: alice.firstProfile,
			});
			expect(probe.posts).toEqual([]);
			expect(probe.counts.all).toBe(0);
			const own = await listPosts({ workspaceId: alice.workspaceId });
			expect(own.posts).toHaveLength(1);
		});
	});
});
