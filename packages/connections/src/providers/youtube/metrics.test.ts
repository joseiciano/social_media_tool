import { describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import { youtubeAdapter } from "./adapter";
import { createFakeGoogle, FAKE_CHANNEL_1 } from "./fake-google";
import { ANALYTICS_URL, VIDEOS_URL } from "./google";
import { fetchAccountMetrics, fetchPostMetrics } from "./metrics";
import { youtubeChannel, youtubeCred, youtubeCtx } from "./test-support";

const ids = (count: number) =>
	Array.from({ length: count }, (_, i) => `vid-${i}`);

function stats(all: string[]): Record<string, Record<string, string>> {
	return Object.fromEntries(
		all.map((id, i) => [
			id,
			{ viewCount: `${i + 10}`, likeCount: `${i + 1}`, commentCount: `${i}` },
		]),
	);
}

describe("fetchPostMetrics", () => {
	it("makes 3 videos.list calls for 120 ids and maps the counts in input order", async () => {
		const all = ids(120);
		const google = createFakeGoogle({ videoStatistics: stats(all) });
		const result = await fetchPostMetrics(
			youtubeCtx({ fetch: google.fetch }),
			youtubeCred(),
			all,
		);
		const calls = google.calls.filter((c) => c.url.startsWith(VIDEOS_URL));
		expect(calls).toHaveLength(3);
		expect(
			calls.map(
				(c) => new URL(c.url).searchParams.get("id")?.split(",").length,
			),
		).toEqual([50, 50, 20]);
		expect(calls[0]?.authorization).toBe("Bearer fake-access-token");
		expect(result.map((r) => r.externalPostId)).toEqual(all);
		expect(result[7]).toEqual({
			externalPostId: "vid-7",
			views: 17,
			likes: 8,
			comments: 7,
			shares: null,
			watchMinutes: null,
			averageViewSeconds: null,
			averageViewPercent: null,
		});
	});

	it("gives null for a missing likeCount, a hidden count and a deleted video", async () => {
		const google = createFakeGoogle({
			videoStatistics: {
				a: { viewCount: "5", commentCount: "2" },
				b: {},
			},
		});
		const result = await fetchPostMetrics(
			youtubeCtx({ fetch: google.fetch }),
			youtubeCred(),
			["a", "b", "gone"],
		);
		expect(result.map((r) => [r.views, r.likes, r.comments])).toEqual([
			[5, null, 2],
			[null, null, null],
			[null, null, null],
		]);
	});

	it("reads counts above 2^31 and asks once for a repeated id", async () => {
		const google = createFakeGoogle({
			videoStatistics: { a: { viewCount: "12345678901" } },
		});
		const result = await fetchPostMetrics(
			youtubeCtx({ fetch: google.fetch }),
			youtubeCred(),
			["a", "a"],
		);
		expect(result.map((r) => r.views)).toEqual([12345678901, 12345678901]);
		expect(
			google.calls.filter((c) => c.url.startsWith(VIDEOS_URL)),
		).toHaveLength(1);
		expect(
			google.calls.filter((c) => c.url.startsWith(ANALYTICS_URL)),
		).toHaveLength(1);
	});

	it("makes one Analytics call per found video and merges the rows by video id", async () => {
		const google = createFakeGoogle({
			videoStatistics: {
				a: { viewCount: "5" },
				b: { viewCount: "6" },
				c: { viewCount: "7" },
			},
			videoPublishedAt: { a: "2026-10-03T08:00:00Z" },
			analyticsVideos: {
				b: {
					shares: 4,
					estimatedMinutesWatched: 90,
					averageViewDuration: 31,
					averageViewPercentage: 52.5,
				},
				a: {
					shares: 1,
					estimatedMinutesWatched: 2,
					averageViewDuration: 3,
					averageViewPercentage: 4,
				},
			},
		});
		const result = await fetchPostMetrics(
			youtubeCtx({
				fetch: google.fetch,
				now: () => new Date("2026-12-10T20:00:00Z"),
			}),
			youtubeCred(),
			["b", "a", "c", "gone"],
		);
		const calls = google.calls.filter((c) => c.url.startsWith(ANALYTICS_URL));
		expect(calls).toHaveLength(3);
		const first = new URL(calls[0]?.url ?? "").searchParams;
		expect(first.get("ids")).toBe("channel==MINE");
		expect(first.get("metrics")).toBe(
			"shares,estimatedMinutesWatched,averageViewDuration,averageViewPercentage",
		);
		expect(first.get("dimensions")).toBeNull();
		expect(first.get("startDate")).toBe("2026-11-01");
		expect(first.get("endDate")).toBe("2026-12-10");
		expect(first.get("filters")).toBe("video==b");
		expect(new URL(calls[1]?.url ?? "").searchParams.get("startDate")).toBe(
			"2026-10-03",
		);
		expect(calls[0]?.authorization).toBe("Bearer fake-access-token");
		expect(
			result.map((r) => [
				r.externalPostId,
				r.views,
				r.shares,
				r.watchMinutes,
				r.averageViewSeconds,
				r.averageViewPercent,
			]),
		).toEqual([
			["b", 6, 4, 90, 31, 52.5],
			["a", 5, 1, 2, 3, 4],
			["c", 7, null, null, null, null],
			["gone", null, null, null, null, null],
		]);
	});

	it("maps a quota error from Analytics to a wait until Pacific midnight", async () => {
		const google = createFakeGoogle({
			videoStatistics: { a: { viewCount: "5" } },
			analyticsFailure: { status: 403, reason: "quotaExceeded" },
		});
		const error = await fetchPostMetrics(
			youtubeCtx({
				fetch: google.fetch,
				now: () => new Date("2026-12-10T20:00:00Z"),
			}),
			youtubeCred(),
			["a"],
		).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(RetryableError);
		expect((error as RetryableError).retryAfterSeconds).toBe(12 * 3600);
	});

	it("reads columns by header name and keeps a null cell null", async () => {
		const google = createFakeGoogle({
			videoStatistics: { a: {} },
			analyticsVideos: { a: { shares: 0, averageViewDuration: 9 } as never },
		});
		const [post] = await fetchPostMetrics(
			youtubeCtx({ fetch: google.fetch }),
			youtubeCred(),
			["a"],
		);
		expect([
			post?.shares,
			post?.watchMinutes,
			post?.averageViewSeconds,
		]).toEqual([0, null, 9]);
	});

	it("uses the Pacific publish date as the start date", async () => {
		const google = createFakeGoogle({
			videoStatistics: { a: {} },
			videoPublishedAt: { a: "2026-11-01T03:00:00Z" },
		});
		await fetchPostMetrics(
			youtubeCtx({
				fetch: google.fetch,
				now: () => new Date("2026-12-10T20:00:00Z"),
			}),
			youtubeCred(),
			["a"],
		);
		const call = google.calls.find((c) => c.url.startsWith(ANALYTICS_URL));
		expect(new URL(call?.url ?? "").searchParams.get("startDate")).toBe(
			"2026-10-31",
		);
	});

	it.each([
		[401, undefined, ReconnectNeededError],
		[400, "badRequest", PermanentError],
		[503, undefined, RetryableError],
	] as const)(
		"maps Analytics status %s to a typed error",
		async (status, reason, type) => {
			const google = createFakeGoogle({
				videoStatistics: { a: {} },
				analyticsFailure: { status, reason },
			});
			await expect(
				fetchPostMetrics(youtubeCtx({ fetch: google.fetch }), youtubeCred(), [
					"a",
				]),
			).rejects.toBeInstanceOf(type);
		},
	);

	it("makes no call for no ids", async () => {
		const google = createFakeGoogle();
		expect(
			await fetchPostMetrics(
				youtubeCtx({ fetch: google.fetch }),
				youtubeCred(),
				[],
			),
		).toEqual([]);
		expect(google.calls).toHaveLength(0);
	});

	it.each([
		[401, undefined, ReconnectNeededError],
		[403, "forbidden", ReconnectNeededError],
		[403, "quotaExceeded", RetryableError],
		[500, undefined, RetryableError],
		[400, "badRequest", PermanentError],
	] as const)(
		"maps status %s %s to a typed error",
		async (status, reason, type) => {
			const google = createFakeGoogle({ videosFailure: { status, reason } });
			await expect(
				fetchPostMetrics(youtubeCtx({ fetch: google.fetch }), youtubeCred(), [
					"a",
				]),
			).rejects.toBeInstanceOf(type);
		},
	);

	it("gives null for one unreadable count and keeps the rest", async () => {
		const ctx = youtubeCtx({
			fetch: (async () =>
				Response.json({
					items: [{ id: "a", statistics: { viewCount: "x", likeCount: "4" } }],
				})) as typeof fetch,
		});
		const [post] = await fetchPostMetrics(ctx, youtubeCred(), ["a"]);
		expect([post?.views, post?.likes]).toEqual([null, 4]);
	});

	it("refuses an answer that is not JSON", async () => {
		const ctx = youtubeCtx({
			fetch: (async () => new Response("no")) as typeof fetch,
		});
		await expect(
			fetchPostMetrics(ctx, youtubeCred(), ["a"]),
		).rejects.toBeInstanceOf(PermanentError);
	});
});

describe("fetchAccountMetrics", () => {
	const run = (options: Parameters<typeof createFakeGoogle>[0]) =>
		fetchAccountMetrics(
			youtubeCtx({
				fetch: createFakeGoogle({ otherTokens: FAKE_CHANNEL_1, ...options })
					.fetch,
			}),
			youtubeCred(),
		);

	it("returns subscriberCount as followers and an empty audience", async () => {
		expect(
			await run({ channelStatistics: { subscriberCount: "4200" } }),
		).toEqual({ followers: 4200, audience: [] });
	});

	it("returns null followers when the subscriber count is hidden", async () => {
		expect(
			await run({
				channelStatistics: {
					subscriberCount: "4200",
					hiddenSubscriberCount: true,
				},
			}),
		).toEqual({ followers: null, audience: [] });
	});

	it("returns null followers when Google sends no statistics", async () => {
		expect(await run({})).toEqual({ followers: null, audience: [] });
	});

	it("maps a failed answer to a typed error", async () => {
		await expect(
			run({ channelsFailure: { status: 401 } }),
		).rejects.toBeInstanceOf(ReconnectNeededError);
		await expect(
			run({ analyticsFailure: { status: 403, reason: "forbidden" } }),
		).rejects.toBeInstanceOf(ReconnectNeededError);
	});

	it("reads the audience of the last 28 days with no subscribedStatus", async () => {
		const google = createFakeGoogle({
			otherTokens: FAKE_CHANNEL_1,
			analyticsAudience: [
				["age18-24", "female", 12.5],
				["age25-34", "male", 30],
				["age25-34", "user_specified", 1.5],
			],
		});
		const account = await fetchAccountMetrics(
			youtubeCtx({
				fetch: google.fetch,
				now: () => new Date("2026-12-10T20:00:00Z"),
			}),
			youtubeCred(),
		);
		expect(account.audience).toEqual([
			{ ageGroup: "age18-24", gender: "female", percent: 12.5 },
			{ ageGroup: "age25-34", gender: "male", percent: 30 },
			{ ageGroup: "age25-34", gender: "user_specified", percent: 1.5 },
		]);
		const calls = google.calls.filter((c) => c.url.startsWith(ANALYTICS_URL));
		expect(calls).toHaveLength(1);
		const query = new URL(calls[0]?.url ?? "").searchParams;
		expect(query.get("startDate")).toBe("2026-11-12");
		expect(query.get("endDate")).toBe("2026-12-10");
		expect(query.get("metrics")).toBe("viewerPercentage");
		expect(query.get("dimensions")).toBe("ageGroup,gender");
		expect(calls[0]?.url).not.toContain("subscribedStatus");
	});
});

describe("adapter", () => {
	it("declares metrics and delegates to the module", async () => {
		expect(youtubeAdapter.capabilities.metrics).toBe(true);
		const google = createFakeGoogle({
			otherTokens: FAKE_CHANNEL_1,
			videoStatistics: { a: { viewCount: "3" } },
			channelStatistics: { subscriberCount: "9" },
		});
		const ctx = youtubeCtx({ fetch: google.fetch });
		const posts = await youtubeAdapter.fetchPostMetrics(
			ctx,
			youtubeCred(),
			youtubeChannel,
			["a"],
		);
		expect(posts[0]?.views).toBe(3);
		const account = await youtubeAdapter.fetchAccountMetrics(
			ctx,
			youtubeCred(),
			youtubeChannel,
		);
		expect(account.followers).toBe(9);
	});
});
