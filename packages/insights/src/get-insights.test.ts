import { env } from "cloudflare:workers";
import {
	getAdapter,
	type ProviderAdapter,
	updateChannel,
} from "@app/connections";
import { getDb } from "@app/db";
import { claimPost, insertPost, markPublished } from "@app/scheduler";
import { fakeChannel } from "@app/scheduler/testing";
import { createTestUsers } from "@app/testing";
import { createProfile, ProfileNotFoundError } from "@app/workspace";
import { afterAll, describe, expect, it } from "vitest";
import { getInsights, POSTS_PER_RANGE_CAP, webUrlOrNull } from "./get-insights";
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
	extra: {
		profile?: string;
		rangeDays?: 7 | 30 | 90;
		adapterOf?: typeof getAdapter;
		tzOffsetMinutes?: number;
	} = {},
) =>
	getInsights(
		{
			workspaceId,
			profile: extra.profile ?? "all",
			rangeDays: extra.rangeDays ?? 30,
			tzOffsetMinutes: extra.tzOffsetMinutes ?? 0,
		},
		NOW,
		{ env, adapterOf: extra.adapterOf },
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
					{ env },
				),
			).rejects.toThrow();
			await expect(
				getInsights(
					{
						workspaceId: alice.workspaceId,
						profile: "all",
						rangeDays: 14 as 7,
						tzOffsetMinutes: 0,
					},
					NOW,
					{ env },
				),
			).rejects.toThrow();
		});
	});
});

async function addSample(
	workspaceId: string,
	channelId: string,
	at: Date,
	followers: number | null,
) {
	await getDb().query(
		"INSERT INTO channel_metric_sample (workspace_id, channel_id, day, captured_at, followers) VALUES ($1, $2, $3, $4, $5)",
		[workspaceId, channelId, at.toISOString().slice(0, 10), at, followers],
	);
}

const withoutMetrics = (id: string, e: typeof env): ProviderAdapter => ({
	...getAdapter(id as "fake", e),
	capabilities: { ...getAdapter(id as "fake", e).capabilities, metrics: false },
});

describe("getInsights channel rows", () => {
	it("sums the latest readings of the range per channel and counts the followers and their change", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { channel } = await fakeChannel(alice.workspaceId);
			await publish(alice.workspaceId, channel.id, 2, {
				readings: [reading(10, 1, null)],
			});
			await publish(alice.workspaceId, channel.id, 3, {
				readings: [reading(5, null, null)],
			});
			await publish(alice.workspaceId, channel.id, 40, {
				readings: [reading(900, 90, 9)],
			});
			await addSample(alice.workspaceId, channel.id, daysAgo(40), 100);
			await addSample(alice.workspaceId, channel.id, daysAgo(20), 1000);
			await addSample(alice.workspaceId, channel.id, daysAgo(1), 1055);
			const result = await ask(alice.workspaceId);
			expect(result.channels).toHaveLength(1);
			expect(result.channels[0]).toMatchObject({
				channelId: channel.id,
				kind: "numbers",
				paused: false,
				views: 15,
				likes: 1,
				comments: null,
				followers: 1055,
				followersChange: 55,
				lastSyncAt: NOW.toISOString(),
			});
			expect(result.generatedAt).toBe(NOW.toISOString());
			const week = await ask(alice.workspaceId, { rangeDays: 7 });
			expect(week.channels[0]).toMatchObject({
				followers: 1055,
				followersChange: null,
			});
		});
	});

	it("keeps a missing follower count a null and a last sync from posts alone", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { channel } = await fakeChannel(alice.workspaceId);
			await publish(alice.workspaceId, channel.id, 2, {
				readings: [reading(4, 0, 0)],
			});
			const [row] = (await ask(alice.workspaceId)).channels;
			expect(row).toMatchObject({
				kind: "numbers",
				views: 4,
				likes: 0,
				followers: null,
				followersChange: null,
				lastSyncAt: NOW.toISOString(),
			});
		});
	});

	it("gives a Buffer channel, a channel without metrics and a new account their own rows", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const direct = await fakeChannel(alice.workspaceId);
			const buffer = await fakeChannel(alice.workspaceId, {
				publishVia: "buffer",
			});
			await publish(alice.workspaceId, buffer.channel.id, 1, {
				via: "buffer",
				readings: [reading(900, 90, 9)],
			});
			await addSample(alice.workspaceId, buffer.channel.id, daysAgo(1), 77);
			const rows = Object.fromEntries(
				(await ask(alice.workspaceId)).channels.map((row) => [
					row.channelId,
					row,
				]),
			);
			expect(rows[direct.channel.id]).toMatchObject({
				kind: "first_sync",
				views: null,
				followers: null,
				lastSyncAt: null,
			});
			expect(rows[buffer.channel.id]).toMatchObject({
				kind: "buffer",
				views: null,
				followers: null,
				lastSyncAt: null,
			});
			const noMetrics = await ask(alice.workspaceId, {
				adapterOf: (id, e) => withoutMetrics(id, e),
			});
			const unavailable = noMetrics.channels.find(
				(row) => row.channelId === direct.channel.id,
			);
			expect(unavailable).toMatchObject({ kind: "unavailable" });
			const unconfigured = await ask(alice.workspaceId, {
				adapterOf: () => {
					throw new Error("not listed");
				},
			});
			expect(
				unconfigured.channels.find((row) => row.channelId === direct.channel.id)
					?.kind,
			).toBe("unavailable");
		});
	});

	it("keeps the last numbers of an account that needs a sign-in, from the status or a blocked row", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const status = await fakeChannel(alice.workspaceId);
			const blocked = await fakeChannel(alice.workspaceId);
			const fresh = await fakeChannel(alice.workspaceId);
			for (const ctx of [status, blocked]) {
				await publish(alice.workspaceId, ctx.channel.id, 2, {
					readings: [reading(20, 2, 1)],
				});
				await addSample(alice.workspaceId, ctx.channel.id, daysAgo(1), 50);
			}
			await getDb().query(
				"UPDATE provider_credential SET status = 'reconnect_needed' WHERE id = $1",
				[status.credentialId],
			);
			await getDb().query(
				"INSERT INTO channel_metric_plan (channel_id, workspace_id, state, reason, due_at) VALUES ($1, $2, 'blocked', 'reconnect_needed', $3)",
				[blocked.channel.id, alice.workspaceId, NOW],
			);
			await getDb().query(
				"INSERT INTO channel_metric_plan (channel_id, workspace_id, state, reason, due_at) VALUES ($1, $2, 'blocked', 'buffer', $3)",
				[fresh.channel.id, alice.workspaceId, NOW],
			);
			const rows = Object.fromEntries(
				(await ask(alice.workspaceId)).channels.map((row) => [
					row.channelId,
					row,
				]),
			);
			for (const ctx of [status, blocked]) {
				expect(rows[ctx.channel.id]).toMatchObject({
					kind: "numbers",
					paused: true,
					views: 20,
					followers: 50,
				});
			}
			expect(rows[fresh.channel.id]).toMatchObject({
				kind: "first_sync",
				paused: false,
			});
		});
	});

	it("follows the profile of the channel and never shows another workspace's channel", async () => {
		const alice = await users.create("alice");
		const bob = await users.create("bob");
		await users.inRequest(async () => {
			const first = await fakeChannel(alice.workspaceId);
			const second = await fakeChannel(alice.workspaceId);
			const other = await fakeChannel(bob.workspaceId);
			const cooking = await createProfile(alice.workspaceId, {
				name: "Cooking",
			});
			await addSample(alice.workspaceId, second.channel.id, daysAgo(1), 9);
			await addSample(bob.workspaceId, other.channel.id, daysAgo(1), 9999);
			await getDb().query("UPDATE channel SET profile_id = $2 WHERE id = $1", [
				second.channel.id,
				cooking.id,
			]);
			const ids = (r: Awaited<ReturnType<typeof ask>>) =>
				r.channels.map((row) => row.channelId).sort();
			expect(ids(await ask(alice.workspaceId))).toEqual(
				[first.channel.id, second.channel.id].sort(),
			);
			const inCooking = await ask(alice.workspaceId, { profile: cooking.id });
			expect(inCooking.channels).toHaveLength(1);
			expect(inCooking.channels[0]).toMatchObject({
				channelId: second.channel.id,
				profileId: cooking.id,
				followers: 9,
			});
			expect(
				ids(await ask(alice.workspaceId, { profile: cooking.id })),
			).not.toContain(first.channel.id);
		});
	});
});

describe("getInsights posts and chart days", () => {
	it("lists the range's posts newest first and sums the latest views by publish day", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { channel } = await fakeChannel(alice.workspaceId);
			const direct = await publish(alice.workspaceId, channel.id, 2, {
				readings: [
					{ at: daysAgo(1.9), reading: { views: 10, likes: 1, comments: 1 } },
					{ at: daysAgo(1), reading: { views: 100, likes: 5, comments: 2 } },
				],
			});
			await publish(alice.workspaceId, channel.id, 2.1, {
				readings: [reading(40, null, null)],
			});
			await publish(alice.workspaceId, channel.id, 3, {
				readings: [{ at: NOW, reading: null }],
			});
			await publish(alice.workspaceId, channel.id, 5);
			const result = await ask(alice.workspaceId, { rangeDays: 7 });
			expect(result.posts.map((p) => p.hasReading)).toEqual([
				true,
				true,
				true,
				false,
			]);
			expect(result.posts[0]).toMatchObject({
				postId: direct,
				views: 100,
				likes: 5,
				comments: 2,
				publishedVia: "api",
				publishDay: "2026-12-18",
			});
			expect(result.posts[2]).toMatchObject({ views: null, hasReading: true });
			const days = Object.fromEntries(
				result.days.map((d) => [d.day, [d.posts, d.views]]),
			);
			expect(days["2026-12-18"]).toEqual([2, 140]);
			expect(days["2026-12-17"]).toEqual([1, null]);
			expect(days["2026-12-15"]).toEqual([1, null]);
			expect(days["2026-12-16"]).toEqual([0, 0]);
			expect(result.days[0]?.day).toBe("2026-12-13");
			expect(result.days.at(-1)?.day).toBe("2026-12-20");
		});
	});

	it("puts a post published at 23:30 UTC on different days for two offsets", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { channel } = await fakeChannel(alice.workspaceId);
			await publish(alice.workspaceId, channel.id, 1.5 + 1 / 48, {
				readings: [reading(7, 0, 0)],
			});
			const utc = await ask(alice.workspaceId, { rangeDays: 7 });
			const east = await ask(alice.workspaceId, {
				rangeDays: 7,
				tzOffsetMinutes: 120,
			});
			const west = await ask(alice.workspaceId, {
				rangeDays: 7,
				tzOffsetMinutes: -300,
			});
			expect(utc.posts[0]?.publishedAt).toBe("2026-12-18T23:30:00.000Z");
			expect(utc.posts[0]?.publishDay).toBe("2026-12-18");
			expect(east.posts[0]?.publishDay).toBe("2026-12-19");
			expect(west.posts[0]?.publishDay).toBe("2026-12-18");
			expect(east.days.find((d) => d.posts > 0)?.day).toBe("2026-12-19");
			expect(utc.days.find((d) => d.posts > 0)?.day).toBe("2026-12-18");
			expect(east.tzOffsetMinutes).toBe(120);
		});
	});

	it("keeps Buffer posts in the list without numbers and out of the chart", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const buffer = await fakeChannel(alice.workspaceId, {
				publishVia: "buffer",
			});
			await publish(alice.workspaceId, buffer.channel.id, 1, {
				via: "buffer",
				readings: [reading(900, 90, 9)],
			});
			const result = await ask(alice.workspaceId);
			expect(result.posts).toHaveLength(1);
			expect(result.posts[0]).toMatchObject({
				publishedVia: "buffer",
				hasReading: false,
				views: null,
			});
			expect(result.days.every((d) => d.posts === 0 && d.views === 0)).toBe(
				true,
			);
		});
	});

	it("returns at most 1000 posts for a capped range", async () => {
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
			expect(result.posts).toHaveLength(POSTS_PER_RANGE_CAP);
			expect(result.capped).toBe(true);
		});
	});
});

describe("getInsights post rows, isolation and links", () => {
	it("keeps another workspace's posts out and keeps only web links", async () => {
		const alice = await users.create("alice");
		const bob = await users.create("bob");
		await users.inRequest(async () => {
			const a = await fakeChannel(alice.workspaceId);
			const b = await fakeChannel(bob.workspaceId);
			await publish(alice.workspaceId, a.channel.id, 1);
			await publish(bob.workspaceId, b.channel.id, 1, {
				readings: [reading(5, 1, 1)],
			});
			const result = await ask(alice.workspaceId, { tzOffsetMinutes: 330 });
			expect(result.posts).toHaveLength(1);
			expect(result.posts[0]).toMatchObject({
				hasReading: false,
				views: null,
				likes: null,
				comments: null,
			});
			expect(result.days.reduce((n, d) => n + d.posts, 0)).toBe(1);
			expect(result.days.find((d) => d.posts > 0)?.views).toBeNull();
		});
		expect(webUrlOrNull("https://example.test/p")).toBe(
			"https://example.test/p",
		);
		expect(webUrlOrNull("javascript:alert(1)")).toBeNull();
		expect(webUrlOrNull("not a url")).toBeNull();
		expect(webUrlOrNull(null)).toBeNull();
	});
});

describe("getInsights profile rows", () => {
	it("gives one row per profile with the sums of its channel rows, and follows a moved account", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const first = await fakeChannel(alice.workspaceId);
			const second = await fakeChannel(alice.workspaceId);
			const third = await fakeChannel(alice.workspaceId);
			const buffer = await fakeChannel(alice.workspaceId, {
				publishVia: "buffer",
			});
			const cooking = await createProfile(alice.workspaceId, {
				name: "Cooking",
			});
			await updateChannel({
				workspaceId: alice.workspaceId,
				channelId: second.channel.id,
				profileId: cooking.id,
			});
			await updateChannel({
				workspaceId: alice.workspaceId,
				channelId: buffer.channel.id,
				profileId: cooking.id,
			});
			await publish(alice.workspaceId, first.channel.id, 2, {
				readings: [reading(10, 1, null)],
			});
			await publish(alice.workspaceId, third.channel.id, 3, {
				readings: [reading(5, 2, 1)],
			});
			await publish(alice.workspaceId, second.channel.id, 2, {
				readings: [reading(100, 20, 3)],
			});
			await publish(alice.workspaceId, buffer.channel.id, 2, {
				via: "buffer",
				readings: [reading(7777, 777, 77)],
			});
			const sumsOf = (
				r: Awaited<ReturnType<typeof ask>>,
				profileId: string,
			) => {
				const rows = r.channels.filter((row) => row.profileId === profileId);
				const sum = (key: "views" | "likes" | "comments") =>
					rows.reduce<number | null>(
						(total, row) =>
							row[key] === null ? total : (total ?? 0) + (row[key] ?? 0),
						null,
					);
				return {
					profileId,
					channels: rows.length,
					views: sum("views"),
					likes: sum("likes"),
					comments: sum("comments"),
				};
			};
			const before = await ask(alice.workspaceId);
			expect(before.profiles).toHaveLength(2);
			const home = before.channels.find(
				(row) => row.channelId === first.channel.id,
			)?.profileId;
			if (!home) throw new Error("channel has no profile");
			expect(before.profiles).toEqual([
				sumsOf(before, home),
				sumsOf(before, cooking.id),
			]);
			expect(before.profiles[0]).toEqual({
				profileId: home,
				channels: 2,
				views: 15,
				likes: 3,
				comments: 1,
			});
			expect(before.profiles[1]).toEqual({
				profileId: cooking.id,
				channels: 2,
				views: 100,
				likes: 20,
				comments: 3,
			});

			await updateChannel({
				workspaceId: alice.workspaceId,
				channelId: second.channel.id,
				profileId: home,
			});
			const after = await ask(alice.workspaceId);
			expect(after.profiles).toEqual([
				{ profileId: home, channels: 3, views: 115, likes: 23, comments: 4 },
				{
					profileId: cooking.id,
					channels: 1,
					views: null,
					likes: null,
					comments: null,
				},
			]);
		});
	});

	it("has no rows for one selected profile or a workspace with one profile", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { channel } = await fakeChannel(alice.workspaceId);
			await publish(alice.workspaceId, channel.id, 2, {
				readings: [reading(10, 1, 1)],
			});
			expect((await ask(alice.workspaceId)).profiles).toEqual([]);
			const cooking = await createProfile(alice.workspaceId, {
				name: "Cooking",
			});
			expect(
				(await ask(alice.workspaceId, { profile: cooking.id })).profiles,
			).toEqual([]);
			expect((await ask(alice.workspaceId)).profiles).toHaveLength(2);
		});
	});

	it("keeps another workspace's profiles and numbers out", async () => {
		const alice = await users.create("alice");
		const bob = await users.create("bob");
		await users.inRequest(async () => {
			const mine = await fakeChannel(alice.workspaceId);
			const theirs = await fakeChannel(bob.workspaceId);
			await createProfile(alice.workspaceId, { name: "Cooking" });
			await createProfile(bob.workspaceId, { name: "Travel" });
			await publish(bob.workspaceId, theirs.channel.id, 2, {
				readings: [reading(9999, 9, 9)],
			});
			await publish(alice.workspaceId, mine.channel.id, 2, {
				readings: [reading(5, 1, 1)],
			});
			const result = await ask(alice.workspaceId);
			expect(result.profiles).toHaveLength(2);
			expect(result.profiles.reduce((n, row) => n + row.channels, 0)).toBe(1);
			expect(result.profiles.map((row) => row.views).sort()).toEqual([5, null]);
		});
	});
});
