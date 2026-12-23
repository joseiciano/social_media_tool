import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { fakeChannel } from "@app/scheduler/testing";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import {
	blockChannelPlan,
	getChannelPlan,
	insertChannelPlan,
	isChannelPlanCurrent,
	listChannelSamples,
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
