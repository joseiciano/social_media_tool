import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { claimPost, insertPost, markPublished } from "@app/scheduler";
import { fakeChannel } from "@app/scheduler/testing";
import { createTestUsers } from "@app/testing";
import { createProfile, ProfileNotFoundError } from "@app/workspace";
import { afterAll, describe, expect, it } from "vitest";
import { getInsights, POSTS_PER_RANGE_CAP } from "./get-insights";
import { finishPostSample, insertPostSamples } from "./sample-store";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const DAY = 86_400_000;
const NOW = new Date("2026-12-20T12:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

type Reading = {
	views: number | null;
	likes: number | null;
	comments: number | null;
};

const full = (r: Reading) => ({
	...r,
	shares: null,
	watchMinutes: null,
	averageViewSeconds: null,
	averageViewPercent: null,
});

async function publish(
	workspaceId: string,
	channelId: string,
	days: number,
	options: {
		readings?: { at: Date; reading: Reading | null }[];
		via?: "api" | "buffer";
	} = {},
) {
	const scheduled = await insertPost({
		workspaceId,
		channelId,
		videoId: null,
		videoName: "clip.mp4",
		caption: "caption",
		options: {},
		scheduledAt: new Date(NOW.getTime() - 10 * DAY),
		submissionId: crypto.randomUUID(),
	});
	const claimed = await claimPost({
		workspaceId,
		postId: scheduled.id,
		version: scheduled.version,
	});
	const externalPostId = `ext-${crypto.randomUUID().slice(0, 8)}`;
	const publishedAt = daysAgo(days);
	await markPublished({
		workspaceId,
		postId: scheduled.id,
		version: claimed?.version ?? scheduled.version,
		externalPostId,
		externalUrl: null,
		publishedVia: options.via ?? "api",
		now: publishedAt,
	});
	const keys = ["1h", "24h", "7d", "30d"] as const;
	const readings = options.readings ?? [];
	await insertPostSamples({
		workspaceId,
		postId: scheduled.id,
		channelId,
		externalPostId,
		publishedAt,
		samples: readings.map((_, i) => ({
			sampleKey: keys[i] ?? "30d",
			dueAt: publishedAt,
		})),
	});
	for (const [i, item] of readings.entries()) {
		await finishPostSample({
			workspaceId,
			postId: scheduled.id,
			sampleKey: keys[i] ?? "30d",
			attempt: 0,
			result: {
				kind: "done",
				reading: item.reading && full(item.reading),
				now: item.at,
			},
		});
	}
	return scheduled.id;
}

const reading = (
	views: number | null,
	likes: number | null,
	comments: number | null,
) => ({ at: NOW, reading: { views, likes, comments } }) as const;

const ask = (
	workspaceId: string,
	extra: { profile?: string; rangeDays?: 7 | 30 | 90 } = {},
) =>
	getInsights(
		{
			workspaceId,
			profile: extra.profile ?? "all",
			rangeDays: extra.rangeDays ?? 30,
			tzOffsetMinutes: 0,
		},
		NOW,
	);

const values = (result: Awaited<ReturnType<typeof ask>>) =>
	Object.fromEntries(result.tiles.map((t) => [t.key, [t.value, t.previous]]));

describe("getInsights", () => {
	it("sums the latest reading of each post in the range and the previous range", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { channel } = await fakeChannel(alice.workspaceId);
			await publish(alice.workspaceId, channel.id, 2, {
				readings: [
					{ at: daysAgo(1.9), reading: { views: 10, likes: 1, comments: 1 } },
					{
						at: daysAgo(1),
						reading: { views: 100, likes: 10, comments: null },
					},
				],
			});
			await publish(alice.workspaceId, channel.id, 20, {
				readings: [reading(50, null, null)],
			});
			await publish(alice.workspaceId, channel.id, 40, {
				readings: [reading(80, 8, 2)],
			});
			await publish(alice.workspaceId, channel.id, 70);
			const thirty = await ask(alice.workspaceId);
			expect(thirty.rangeDays).toBe(30);
			expect(values(thirty)).toEqual({
				views: [150, 80],
				likes: [10, 8],
				comments: [null, 2],
				posts: [2, 1],
			});
			expect(thirty.capped).toBe(false);
			expect(values(await ask(alice.workspaceId, { rangeDays: 7 }))).toEqual({
				views: [100, null],
				likes: [10, null],
				comments: [null, null],
				posts: [1, 0],
			});
			expect(
				values(await ask(alice.workspaceId, { rangeDays: 90 })).posts,
			).toEqual([4, 0]);
		});
	});

	it("gives null, not 0, when a post has no reading or only null values", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { channel } = await fakeChannel(alice.workspaceId);
			await publish(alice.workspaceId, channel.id, 1);
			await publish(alice.workspaceId, channel.id, 2, {
				readings: [{ at: NOW, reading: null }],
			});
			expect(values(await ask(alice.workspaceId))).toEqual({
				views: [null, null],
				likes: [null, null],
				comments: [null, null],
				posts: [2, 0],
			});
		});
	});

	it("counts a Buffer post as published but adds no numbers from it", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const direct = await fakeChannel(alice.workspaceId);
			const buffer = await fakeChannel(alice.workspaceId, {
				publishVia: "buffer",
			});
			await publish(alice.workspaceId, direct.channel.id, 1, {
				readings: [reading(5, 1, 1)],
			});
			await publish(alice.workspaceId, buffer.channel.id, 1, {
				via: "buffer",
				readings: [reading(900, 90, 9)],
			});
			expect(values(await ask(alice.workspaceId))).toEqual({
				views: [5, null],
				likes: [1, null],
				comments: [1, null],
				posts: [2, 0],
			});
		});
	});

	it("filters to one profile and refuses the profile of another workspace", async () => {
		const alice = await users.create("alice");
		const bob = await users.create("bob");
		await users.inRequest(async () => {
			const first = await fakeChannel(alice.workspaceId);
			const second = await fakeChannel(alice.workspaceId);
			const cooking = await createProfile(alice.workspaceId, {
				name: "Cooking",
			});
			await getDb().query("UPDATE channel SET profile_id = $2 WHERE id = $1", [
				second.channel.id,
				cooking.id,
			]);
			await publish(alice.workspaceId, first.channel.id, 1, {
				readings: [reading(7, 1, 1)],
			});
			await publish(alice.workspaceId, second.channel.id, 1, {
				readings: [reading(30, 3, 3)],
			});
			expect(values(await ask(alice.workspaceId)).views).toEqual([37, null]);
			expect(
				values(await ask(alice.workspaceId, { profile: cooking.id })).views,
			).toEqual([30, null]);
			await expect(
				ask(bob.workspaceId, { profile: cooking.id }),
			).rejects.toBeInstanceOf(ProfileNotFoundError);
			const bobs = await ask(bob.workspaceId);
			expect(values(bobs)).toEqual({
				views: [null, null],
				likes: [null, null],
				comments: [null, null],
				posts: [0, 0],
			});
		});
	});

	it("counts the newest 1000 posts of a range and says so", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { channel } = await fakeChannel(alice.workspaceId);
			await getDb().query(
				`INSERT INTO post (workspace_id, channel_id, video_name, caption, scheduled_at, submission_id,
					status, external_post_id, published_at, published_via)
				SELECT $1, $2, 'clip.mp4', 'c', $3, gen_random_uuid(), 'published', 'e' || n, $3::timestamptz - n * interval '1 second', 'api'
				FROM generate_series(1, $4::int) n`,
				[alice.workspaceId, channel.id, daysAgo(1), POSTS_PER_RANGE_CAP + 5],
			);
			const result = await ask(alice.workspaceId);
			expect(values(result).posts).toEqual([POSTS_PER_RANGE_CAP, 0]);
			expect(result.capped).toBe(true);
		});
	});

	it("rejects an offset or range outside the allowed values", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			await expect(
				getInsights(
					{
						workspaceId: alice.workspaceId,
						profile: "all",
						rangeDays: 30,
						tzOffsetMinutes: 900,
					},
					NOW,
				),
			).rejects.toThrow();
			await expect(
				getInsights({
					workspaceId: alice.workspaceId,
					profile: "all",
					rangeDays: 14 as 7,
					tzOffsetMinutes: 0,
				}),
			).rejects.toThrow();
		});
	});
});
