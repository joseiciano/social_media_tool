import { env } from "cloudflare:workers";
import { disconnectChannel } from "@app/connections";
import { getDb } from "@app/db";
import { claimPost, insertPost, markPublished } from "@app/scheduler";
import { fakeChannel } from "@app/scheduler/testing";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { summarizeInsights } from "./account-deletion";
import { getInsights } from "./get-insights";
import {
	finishPostSample,
	insertChannelPlan,
	insertPostSamples,
} from "./sample-store";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const NOW = new Date("2026-12-20T12:00:00Z");

async function publishWithReading(
	workspaceId: string,
	channelId: string,
	state: "done" | "pending" = "done",
) {
	const scheduled = await insertPost({
		workspaceId,
		channelId,
		videoId: null,
		videoName: "clip.mp4",
		caption: "caption",
		options: {},
		scheduledAt: new Date(NOW.getTime() - 86_400_000),
		submissionId: crypto.randomUUID(),
	});
	const claimed = await claimPost({
		workspaceId,
		postId: scheduled.id,
		version: scheduled.version,
	});
	await markPublished({
		workspaceId,
		postId: scheduled.id,
		version: claimed?.version ?? scheduled.version,
		externalPostId: `ext-${crypto.randomUUID().slice(0, 8)}`,
		externalUrl: null,
		publishedVia: "api",
		now: new Date(NOW.getTime() - 86_400_000),
	});
	const keys = ["1h", "24h"] as const;
	for (const sampleKey of keys) {
		await insertPostSamples({
			workspaceId,
			postId: scheduled.id,
			channelId,
			externalPostId: "ext",
			publishedAt: new Date(NOW.getTime() - 86_400_000),
			samples: [{ sampleKey, dueAt: new Date(NOW.getTime() - 3_600_000) }],
		});
		if (state === "done") {
			await finishPostSample({
				workspaceId,
				postId: scheduled.id,
				sampleKey,
				attempt: 0,
				result: {
					kind: "done",
					reading: {
						views: 5,
						likes: 1,
						comments: 0,
						shares: null,
						watchMinutes: null,
						averageViewSeconds: null,
						averageViewPercent: null,
					},
					now: NOW,
				},
			});
		}
	}
	return scheduled.id;
}

const accountSample = (workspaceId: string, channelId: string, day: string) =>
	getDb().query(
		"INSERT INTO channel_metric_sample (workspace_id, channel_id, day, captured_at, followers) VALUES ($1, $2, $3, now(), 10)",
		[workspaceId, channelId, day],
	);

async function counts(workspaceId: string, channelId?: string) {
	const scope = channelId ? "AND channel_id = $2" : "";
	const params = channelId ? [workspaceId, channelId] : [workspaceId];
	const n = async (table: string) =>
		Number(
			(
				await getDb().query(
					`SELECT count(*)::int AS n FROM ${table} WHERE workspace_id = $1 ${scope}`,
					params,
				)
			).rows[0]?.n,
		);
	return {
		posts: await n("post_metric_sample"),
		plans: await n("channel_metric_plan"),
		accounts: await n("channel_metric_sample"),
	};
}

describe("summarizeInsights", () => {
	it("words posts and accounts, singular and plural, one kind alone, and nothing when both are 0", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const ws = alice.workspaceId;
			expect(await summarizeInsights(ws)).toEqual([]);

			const a = await fakeChannel(ws);
			await publishWithReading(ws, a.channel.id);
			expect(await summarizeInsights(ws)).toEqual([
				"Metric history of 1 post is deleted.",
			]);

			await accountSample(ws, a.channel.id, "2026-12-19");
			await accountSample(ws, a.channel.id, "2026-12-20");
			expect(await summarizeInsights(ws)).toEqual([
				"Metric history of 1 post and 1 account is deleted.",
			]);

			const b = await fakeChannel(ws);
			await publishWithReading(ws, a.channel.id);
			await publishWithReading(ws, b.channel.id);
			await accountSample(ws, b.channel.id, "2026-12-20");
			expect(await summarizeInsights(ws)).toEqual([
				"Metric history of 3 posts and 2 accounts is deleted.",
			]);
		});
	});

	it("counts accounts alone, ignores pending readings and other workspaces", async () => {
		const alice = await users.create("alice");
		const bob = await users.create("bob");
		await users.inRequest(async () => {
			const a = await fakeChannel(alice.workspaceId);
			await publishWithReading(alice.workspaceId, a.channel.id, "pending");
			expect(await summarizeInsights(alice.workspaceId)).toEqual([]);
			await accountSample(alice.workspaceId, a.channel.id, "2026-12-20");
			expect(await summarizeInsights(alice.workspaceId)).toEqual([
				"Metric history of 1 account is deleted.",
			]);
			expect(await summarizeInsights(bob.workspaceId)).toEqual([]);
		});
	});
});

describe("disconnect", () => {
	it("removes every reading, plan and sample of the channel and keeps another channel's rows", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const ws = alice.workspaceId;
			const gone = await fakeChannel(ws);
			const kept = await fakeChannel(ws);
			for (const c of [gone, kept]) {
				await publishWithReading(ws, c.channel.id);
				await accountSample(ws, c.channel.id, "2026-12-20");
				await insertChannelPlan({
					workspaceId: ws,
					channelId: c.channel.id,
					dueAt: NOW,
				});
			}
			expect(await counts(ws, gone.channel.id)).toEqual({
				posts: 2,
				plans: 1,
				accounts: 1,
			});

			await disconnectChannel({ workspaceId: ws, channelId: gone.channel.id });

			expect(await counts(ws, gone.channel.id)).toEqual({
				posts: 0,
				plans: 0,
				accounts: 0,
			});
			expect(await counts(ws, kept.channel.id)).toEqual({
				posts: 2,
				plans: 1,
				accounts: 1,
			});
		});
	});
});

describe("switch to Buffer and back", () => {
	it("keeps the rows while the page hides them, and shows them again", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const ws = alice.workspaceId;
			const { channel, credentialId } = await fakeChannel(ws);
			const buffer = await fakeChannel(ws, { publishVia: "buffer" });
			await publishWithReading(ws, channel.id);
			await accountSample(ws, channel.id, "2026-12-20");
			const before = await counts(ws, channel.id);
			const ask = () =>
				getInsights(
					{
						workspaceId: ws,
						profile: "all",
						rangeDays: 30,
						tzOffsetMinutes: 0,
					},
					NOW,
					{ env },
				);
			const row = async () =>
				(await ask()).channels.find((c) => c.channelId === channel.id);
			expect((await row())?.kind).toBe("numbers");

			await getDb().query(
				"UPDATE channel SET publish_via = 'buffer', credential_id = $2 WHERE id = $1",
				[channel.id, buffer.credentialId],
			);
			expect(await counts(ws, channel.id)).toEqual(before);
			const hidden = await row();
			expect(hidden?.kind).toBe("buffer");
			expect(hidden?.views).toBeNull();
			expect(hidden?.followers).toBeNull();

			await getDb().query(
				"UPDATE channel SET publish_via = 'api', credential_id = $2 WHERE id = $1",
				[channel.id, credentialId],
			);
			const shown = await row();
			expect(shown?.kind).toBe("numbers");
			expect(shown?.followers).toBe(10);
		});
	});
});
