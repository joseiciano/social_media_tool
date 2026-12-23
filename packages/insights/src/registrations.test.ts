import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { fakeChannel } from "@app/scheduler/testing";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { lastSyncByChannel } from "./registrations";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const NOW = new Date("2026-12-20T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

async function sample(workspaceId: string, channelId: string, at: Date) {
	await getDb().query(
		"INSERT INTO channel_metric_sample (workspace_id, channel_id, day, captured_at, followers) VALUES ($1, $2, $3, $4, 1)",
		[workspaceId, channelId, at.toISOString().slice(0, 10), at],
	);
}

describe("lastSyncByChannel", () => {
	it("words the age of the latest sample in each band", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const ages: [number, string][] = [
				[10_000, "Synced just now"],
				[59_999, "Synced just now"],
				[MINUTE, "Synced 1 min ago"],
				[3 * MINUTE, "Synced 3 min ago"],
				[59 * MINUTE, "Synced 59 min ago"],
				[HOUR, "Synced 1 hour ago"],
				[2 * HOUR + 30 * MINUTE, "Synced 2 hours ago"],
				[23 * HOUR, "Synced 23 hours ago"],
				[DAY, "Synced 1 day ago"],
				[2 * DAY + 3 * HOUR, "Synced 2 days ago"],
			];
			const channels = [];
			for (const [age, text] of ages) {
				const { channel } = await fakeChannel(alice.workspaceId);
				await sample(alice.workspaceId, channel.id, ago(age));
				channels.push({ id: channel.id, text });
			}
			const result = await lastSyncByChannel(
				alice.workspaceId,
				channels.map((c) => c.id),
				NOW,
			);
			for (const c of channels) expect(result.get(c.id)).toBe(c.text);
		});
	});

	it("uses the newest sample, leaves out Buffer channels, new channels and other workspaces", async () => {
		const alice = await users.create("alice");
		const bob = await users.create("bob");
		await users.inRequest(async () => {
			const direct = await fakeChannel(alice.workspaceId);
			const buffer = await fakeChannel(alice.workspaceId, {
				publishVia: "buffer",
			});
			const fresh = await fakeChannel(alice.workspaceId);
			const other = await fakeChannel(bob.workspaceId);
			await sample(alice.workspaceId, direct.channel.id, ago(5 * DAY));
			await sample(alice.workspaceId, direct.channel.id, ago(2 * HOUR));
			await sample(alice.workspaceId, buffer.channel.id, ago(HOUR));
			await sample(bob.workspaceId, other.channel.id, ago(HOUR));
			const ids = [
				direct.channel.id,
				buffer.channel.id,
				fresh.channel.id,
				other.channel.id,
			];
			const result = await lastSyncByChannel(alice.workspaceId, ids, NOW);
			expect([...result.entries()]).toEqual([
				[direct.channel.id, "Synced 2 hours ago"],
			]);
			expect(
				(await lastSyncByChannel(alice.workspaceId, ["not-an-id"], NOW)).size,
			).toBe(0);
		});
	});
});
