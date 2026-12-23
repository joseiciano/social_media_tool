import { describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import { youtubeAdapter } from "./adapter";
import { createFakeGoogle, FAKE_CHANNEL_1 } from "./fake-google";
import { VIDEOS_URL } from "./google";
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
		expect(google.calls).toHaveLength(1);
	});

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

	it("returns subscriberCount as followers and no audience", async () => {
		expect(
			await run({ channelStatistics: { subscriberCount: "4200" } }),
		).toEqual({ followers: 4200, audience: null });
	});

	it("returns null followers when the subscriber count is hidden", async () => {
		expect(
			await run({
				channelStatistics: {
					subscriberCount: "4200",
					hiddenSubscriberCount: true,
				},
			}),
		).toEqual({ followers: null, audience: null });
	});

	it("returns null followers when Google sends no statistics", async () => {
		expect(await run({})).toEqual({ followers: null, audience: null });
	});

	it("maps a failed answer to a typed error", async () => {
		await expect(
			run({ channelsFailure: { status: 401 } }),
		).rejects.toBeInstanceOf(ReconnectNeededError);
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
