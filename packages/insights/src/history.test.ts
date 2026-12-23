import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { claimPost, insertPost, markPublished } from "@app/scheduler";
import { fakeChannel } from "@app/scheduler/testing";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import {
	getChannelHistory,
	getPostHistory,
	HistoryNotFoundError,
} from "./history";
import { finishPostSample, insertPostSamples } from "./sample-store";
import { SAMPLE_AGE_MS, SAMPLE_KEYS, type SampleKey } from "./sync-plan";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const NOW = new Date("2026-12-23T12:00:00Z");

async function publishedPost(
	workspaceId: string,
	options: { publishVia?: "api" | "buffer"; keys?: readonly SampleKey[] } = {},
) {
	const { channel } = await fakeChannel(workspaceId, {
		publishVia: options.publishVia ?? "api",
	});
	const scheduled = await insertPost({
		workspaceId,
		channelId: channel.id,
		videoId: null,
		videoName: "clip.mp4",
		caption: "history caption",
		options: {},
		scheduledAt: new Date(Date.now() - 1000),
		submissionId: crypto.randomUUID(),
	});
	const claimed = await claimPost({
		workspaceId,
		postId: scheduled.id,
		version: scheduled.version,
	});
	const publishedAt = new Date(NOW.getTime() - 3 * 3_600_000);
	const externalPostId = `fake-post-${crypto.randomUUID().slice(0, 8)}`;
	await markPublished({
		workspaceId,
		postId: scheduled.id,
		version: claimed?.version ?? scheduled.version,
		externalPostId,
		externalUrl: null,
		publishedVia: options.publishVia ?? "api",
		now: publishedAt,
	});
	await insertPostSamples({
		workspaceId,
		postId: scheduled.id,
		channelId: channel.id,
		externalPostId,
		publishedAt,
		samples: (options.keys ?? SAMPLE_KEYS).map((sampleKey) => ({
			sampleKey,
			dueAt: new Date(publishedAt.getTime() + SAMPLE_AGE_MS[sampleKey]),
		})),
	});
	return { postId: scheduled.id, channelId: channel.id };
}

async function finish(
	workspaceId: string,
	postId: string,
	key: SampleKey,
	result: Parameters<typeof finishPostSample>[0]["result"],
) {
	await finishPostSample({
		workspaceId,
		postId,
		sampleKey: key,
		attempt: 0,
		result,
	});
}

describe("getPostHistory", () => {
	it("returns the planned readings in key order with state, reason and numbers", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { postId } = await publishedPost(alice.workspaceId);
			await finish(alice.workspaceId, postId, "1h", {
				kind: "done",
				now: new Date("2026-12-23T09:30:00Z"),
				reading: {
					views: 10,
					likes: 2,
					comments: 1,
					shares: 3,
					watchMinutes: 4.5,
					averageViewSeconds: 12,
					averageViewPercent: 40,
				},
			});
			await finish(alice.workspaceId, postId, "24h", {
				kind: "blocked",
				reason: "reconnect_needed",
			});
			await finish(alice.workspaceId, postId, "7d", {
				kind: "skipped",
				reason: "long_wait",
			});
			await finish(alice.workspaceId, postId, "30d", {
				kind: "done",
				now: NOW,
				reading: null,
			});
			const history = await getPostHistory({
				workspaceId: alice.workspaceId,
				postId,
			});
			expect(history.readings.map((r) => r.sampleKey)).toEqual([
				"1h",
				"24h",
				"7d",
				"30d",
			]);
			expect(history.caption).toBe("history caption");
			const [done, blocked, skipped, noData] = history.readings;
			expect(done).toMatchObject({
				state: "done",
				reason: null,
				capturedAt: "2026-12-23T09:30:00.000Z",
				views: 10,
				likes: 2,
				comments: 1,
				shares: 3,
				watchMinutes: 4.5,
				averageViewSeconds: 12,
				averageViewPercent: 40,
			});
			expect(blocked).toMatchObject({
				state: "blocked",
				reason: "reconnect_needed",
				capturedAt: null,
				views: null,
			});
			expect(skipped).toMatchObject({ state: "skipped", reason: "long_wait" });
			expect(noData).toMatchObject({ state: "done", reason: "no_data" });
		});
	});

	it("returns a pending row with its due time", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { postId } = await publishedPost(alice.workspaceId, {
				keys: ["24h", "7d"],
			});
			const history = await getPostHistory({
				workspaceId: alice.workspaceId,
				postId,
			});
			expect(history.readings.map((r) => r.sampleKey)).toEqual(["24h", "7d"]);
			expect(history.readings[0]).toMatchObject({
				state: "pending",
				reason: null,
			});
			expect(history.readings[0]?.dueAt).toBe("2026-12-24T09:00:00.000Z");
		});
	});

	for (const reason of ["rejected", "unavailable", "too_late"]) {
		it(`keeps the stored reason ${reason}`, async () => {
			const alice = await users.create("alice");
			await users.inRequest(async () => {
				const { postId } = await publishedPost(alice.workspaceId, {
					keys: ["1h"],
				});
				await finish(alice.workspaceId, postId, "1h", {
					kind: "skipped",
					reason,
				});
				const history = await getPostHistory({
					workspaceId: alice.workspaceId,
					postId,
				});
				expect(history.readings[0]).toMatchObject({
					state: "skipped",
					reason,
				});
			});
		});
	}

	it("hides a post of a Buffer channel like a missing post", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { postId } = await publishedPost(alice.workspaceId, {
				publishVia: "buffer",
			});
			await expect(
				getPostHistory({ workspaceId: alice.workspaceId, postId }),
			).rejects.toBeInstanceOf(HistoryNotFoundError);
		});
	});

	it("gives the same not-found error for a post of another workspace, a missing post and a post not published", async () => {
		const alice = await users.create("alice");
		const bob = await users.create("bob");
		const bobPost = await users.inRequest(async () =>
			publishedPost(bob.workspaceId),
		);
		await users.inRequest(async () => {
			const scheduled = await insertPost({
				workspaceId: alice.workspaceId,
				channelId: (await fakeChannel(alice.workspaceId)).channel.id,
				videoId: null,
				videoName: "clip.mp4",
				caption: "not yet",
				options: {},
				scheduledAt: new Date(Date.now() + 3_600_000),
				submissionId: crypto.randomUUID(),
			});
			const errors: unknown[] = [];
			for (const postId of [
				bobPost.postId,
				crypto.randomUUID(),
				scheduled.id,
			]) {
				errors.push(
					await getPostHistory({
						workspaceId: alice.workspaceId,
						postId,
					}).catch((error: unknown) => error),
				);
			}
			for (const error of errors) {
				expect(error).toBeInstanceOf(HistoryNotFoundError);
			}
			expect(new Set(errors.map((e) => (e as Error).message)).size).toBe(1);
			const own = await getPostHistory({
				workspaceId: bob.workspaceId,
				postId: bobPost.postId,
			});
			expect(own.postId).toBe(bobPost.postId);
		});
	});
});

async function addSample(
	workspaceId: string,
	channelId: string,
	day: string,
	followers: number | null,
	audience: unknown = null,
) {
	await getDb().query(
		"INSERT INTO channel_metric_sample (workspace_id, channel_id, day, captured_at, followers, audience) VALUES ($1, $2, $3::date, $3::timestamptz, $4, $5::jsonb)",
		[
			workspaceId,
			channelId,
			day,
			followers,
			audience === null ? null : JSON.stringify(audience),
		],
	);
}

describe("getChannelHistory", () => {
	it("returns the last 90 days newest first", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { channel } = await fakeChannel(alice.workspaceId);
			await addSample(alice.workspaceId, channel.id, "2026-12-21", 100);
			await addSample(alice.workspaceId, channel.id, "2026-12-23", 130, [
				{ ageGroup: "18-24", gender: "female", percent: 50 },
			]);
			await addSample(alice.workspaceId, channel.id, "2026-12-22", null);
			await addSample(alice.workspaceId, channel.id, "2026-09-25", 5);
			await addSample(alice.workspaceId, channel.id, "2026-09-24", 4);
			const history = await getChannelHistory(
				{ workspaceId: alice.workspaceId, channelId: channel.id },
				NOW,
			);
			expect(history.days.map((d) => [d.day, d.followers])).toEqual([
				["2026-12-23", 130],
				["2026-12-22", null],
				["2026-12-21", 100],
				["2026-09-25", 5],
			]);
			expect(history.days[0]?.audience).toEqual([
				{ ageGroup: "18-24", gender: "female", percent: 50 },
			]);
		});
	});

	it("returns no days for a Buffer channel", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { channel } = await fakeChannel(alice.workspaceId, {
				publishVia: "buffer",
			});
			await addSample(alice.workspaceId, channel.id, "2026-12-23", 9);
			const history = await getChannelHistory(
				{ workspaceId: alice.workspaceId, channelId: channel.id },
				NOW,
			);
			expect(history.days).toEqual([]);
		});
	});

	it("gives the same not-found error for a channel of another workspace and a missing one", async () => {
		const alice = await users.create("alice");
		const bob = await users.create("bob");
		const bobChannel = await users.inRequest(
			async () => (await fakeChannel(bob.workspaceId)).channel.id,
		);
		await users.inRequest(async () => {
			const errors: unknown[] = [];
			for (const channelId of [bobChannel, crypto.randomUUID()]) {
				errors.push(
					await getChannelHistory({
						workspaceId: alice.workspaceId,
						channelId,
					}).catch((error: unknown) => error),
				);
			}
			for (const error of errors) {
				expect(error).toBeInstanceOf(HistoryNotFoundError);
			}
			expect(new Set(errors.map((e) => (e as Error).message)).size).toBe(1);
		});
	});
});
