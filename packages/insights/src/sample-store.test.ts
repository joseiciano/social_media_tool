import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { fakeChannel } from "@app/scheduler/testing";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import {
	blockChannelPlan,
	getChannelPlan,
	insertChannelPlan,
	insertPostSamples,
	isChannelPlanCurrent,
	listChannelSamples,
	listPostSamples,
	recordReadingAndMovePlan,
} from "./sample-store";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const DUE = new Date("2026-12-22T10:07:00Z");
const move = (workspaceId: string, channelId: string, attempt: number) => ({
	workspaceId,
	channelId,
	attempt,
	reading: { followers: 5, audience: null },
	now: new Date("2026-12-22T10:08:00Z"),
	nextDueAt: (old: Date) => new Date(old.getTime() + 86_400_000),
});

async function setup() {
	const alice = await users.create("alice");
	return users.inRequest(async () => {
		const { channel } = await fakeChannel(alice.workspaceId);
		await insertChannelPlan({
			workspaceId: alice.workspaceId,
			channelId: channel.id,
			dueAt: DUE,
		});
		return { workspaceId: alice.workspaceId, channelId: channel.id };
	});
}

describe("channel metric store", () => {
	it("inserts one plan row per channel", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			expect(await insertChannelPlan({ ...ctx, dueAt: new Date() })).toBe(
				false,
			);
			expect(
				await getChannelPlan(ctx.workspaceId, ctx.channelId),
			).toMatchObject({ state: "pending", attempt: 0, dueAt: DUE });
		});
	});

	it("moves the plan once and treats a retry after the commit as the same move", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const first = await recordReadingAndMovePlan(
				move(ctx.workspaceId, ctx.channelId, 0),
			);
			expect(first).toEqual({
				moved: true,
				dueAt: "2026-12-23T10:07:00.000Z",
				attempt: 1,
			});
			const retry = await recordReadingAndMovePlan(
				move(ctx.workspaceId, ctx.channelId, 0),
			);
			expect(retry).toEqual(first);
			expect(
				await listChannelSamples(ctx.workspaceId, ctx.channelId),
			).toHaveLength(1);
			expect(
				await recordReadingAndMovePlan(move(ctx.workspaceId, ctx.channelId, 5)),
			).toBeNull();
		});
	});

	it("guards the block and the current check by attempt and workspace", async () => {
		const ctx = await setup();
		const other = await users.create("bob");
		await users.inRequest(async () => {
			expect(
				await isChannelPlanCurrent(ctx.workspaceId, ctx.channelId, 0),
			).toBe(true);
			expect(
				await isChannelPlanCurrent(ctx.workspaceId, ctx.channelId, 1),
			).toBe(false);
			expect(
				await isChannelPlanCurrent(other.workspaceId, ctx.channelId, 0),
			).toBe(false);
			const input = { ...ctx, attempt: 1, reason: "reconnect_needed" };
			expect(await blockChannelPlan(input)).toBe(false);
			expect(await blockChannelPlan({ ...input, attempt: 0 })).toBe(true);
			expect(
				await isChannelPlanCurrent(ctx.workspaceId, ctx.channelId, 0),
			).toBe(false);
		});
	});

	it("deletes the plan and its samples with the channel", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await recordReadingAndMovePlan(move(ctx.workspaceId, ctx.channelId, 0));
			await getDb().query("DELETE FROM channel WHERE id = $1", [ctx.channelId]);
			expect(await getChannelPlan(ctx.workspaceId, ctx.channelId)).toBeNull();
			expect(await listChannelSamples(ctx.workspaceId, ctx.channelId)).toEqual(
				[],
			);
		});
	});

	it("rejects an audience that does not match its shape on read", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await getDb().query(
				"INSERT INTO channel_metric_sample (workspace_id, channel_id, day, captured_at, audience) VALUES ($1, $2, '2026-12-22', now(), '{\"bad\":1}'::jsonb)",
				[ctx.workspaceId, ctx.channelId],
			);
			await expect(
				listChannelSamples(ctx.workspaceId, ctx.channelId),
			).rejects.toThrow();
		});
	});
});

describe("post metric samples", () => {
	async function postSetup() {
		const ctx = await setup();
		return users.inRequest(async () => {
			const post = await getDb().query(
				"INSERT INTO post (workspace_id, channel_id, video_name, caption, scheduled_at, submission_id, status, external_post_id, published_at) VALUES ($1, $2, 'clip.mp4', 'c', now(), gen_random_uuid(), 'published', 'ext-1', now()) RETURNING id",
				[ctx.workspaceId, ctx.channelId],
			);
			const postId = String(post.rows[0]?.id);
			await insertPostSamples({
				workspaceId: ctx.workspaceId,
				postId,
				channelId: ctx.channelId,
				externalPostId: "ext-1",
				publishedAt: DUE,
				samples: [
					{ sampleKey: "1h", dueAt: new Date(DUE.getTime() + 3_600_000) },
					{ sampleKey: "24h", dueAt: new Date(DUE.getTime() + 86_400_000) },
				],
			});
			return { ...ctx, postId };
		});
	}

	it("plans one pending row per key and leaves an existing key alone", async () => {
		const ctx = await postSetup();
		await users.inRequest(async () => {
			const rows = await listPostSamples(ctx.workspaceId, ctx.postId);
			expect(rows.map((row) => row.sampleKey)).toEqual(["1h", "24h"]);
			expect(rows[0]).toMatchObject({
				state: "pending",
				attempt: 0,
				capturedAt: null,
				views: null,
				externalPostId: "ext-1",
			});
			expect(
				await insertPostSamples({
					workspaceId: ctx.workspaceId,
					postId: ctx.postId,
					channelId: ctx.channelId,
					externalPostId: "ext-1",
					publishedAt: DUE,
					samples: [{ sampleKey: "1h", dueAt: new Date() }],
				}),
			).toBe(0);
		});
	});

	it("refuses a done row without captured_at", async () => {
		const ctx = await postSetup();
		await users.inRequest(async () => {
			await expect(
				getDb().query(
					"UPDATE post_metric_sample SET state = 'done' WHERE post_id = $1 AND sample_key = '1h'",
					[ctx.postId],
				),
			).rejects.toThrow();
		});
	});

	it("deletes the rows with the post and with the channel", async () => {
		const ctx = await postSetup();
		await users.inRequest(async () => {
			await getDb().query("DELETE FROM post WHERE id = $1", [ctx.postId]);
			expect(await listPostSamples(ctx.workspaceId, ctx.postId)).toEqual([]);
		});
		const other = await postSetup();
		await users.inRequest(async () => {
			await getDb().query("DELETE FROM channel WHERE id = $1", [
				other.channelId,
			]);
			expect(await listPostSamples(other.workspaceId, other.postId)).toEqual(
				[],
			);
		});
	});
});
