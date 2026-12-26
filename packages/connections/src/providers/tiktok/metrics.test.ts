import { describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import { tiktokAdapter } from "./adapter";
import { createFakeTikTok, FAKE_TIKTOK_ACCOUNT_1 } from "./fake-tiktok";
import { tiktokChannel, tiktokCred, tiktokCtx } from "./test-support";

const BIG = "7123456789012345678";

function setup(metrics: Parameters<typeof createFakeTikTok>[0] = {}) {
	const fake = createFakeTikTok({
		otherTokens: FAKE_TIKTOK_ACCOUNT_1,
		...metrics,
	});
	return { fake, ctx: tiktokCtx({ fetch: fake.fetch }) };
}

const idsAsStrings = (count: number) =>
	Array.from({ length: count }, (_, i) => `70000000000000000${100 + i}`);

describe("fetchPostMetrics", () => {
	it("sends 45 ids as three requests of 20, 20 and 5", async () => {
		const all = idsAsStrings(45);
		const { fake, ctx } = setup({
			metrics: {
				videos: Object.fromEntries(
					all.map((id, i) => [id, { view_count: i, like_count: 1 }]),
				),
			},
		});
		const result = await tiktokAdapter.fetchPostMetrics(
			ctx,
			tiktokCred(),
			tiktokChannel,
			all,
		);
		expect(fake.videoQueries().map((batch) => batch.length)).toEqual([
			20, 20, 5,
		]);
		expect(fake.videoQueries().flat()).toEqual(all);
		expect(result.map((record) => record.externalPostId)).toEqual(all);
		expect(result[44]?.views).toBe(44);
	});

	it("maps views, likes, comments and shares and leaves the rest null", async () => {
		const { fake, ctx } = setup({
			metrics: {
				videos: {
					[BIG]: {
						view_count: 1000,
						like_count: 100,
						comment_count: 10,
						share_count: 5,
					},
				},
			},
		});
		const [record] = await tiktokAdapter.fetchPostMetrics(
			ctx,
			tiktokCred(),
			tiktokChannel,
			[BIG],
		);
		expect(record).toEqual({
			externalPostId: BIG,
			views: 1000,
			likes: 100,
			comments: 10,
			shares: 5,
			watchMinutes: null,
			averageViewSeconds: null,
			averageViewPercent: null,
		});
		const call = fake.calls.find((c) => c.url.endsWith("/video/query/"));
		expect(call?.method).toBe("POST");
		expect(call?.search).toBe(
			"fields=id,view_count,like_count,comment_count,share_count",
		);
		expect(call?.authorization).toBe(
			`Bearer ${tiktokCred().secret.accessToken}`,
		);
		expect(call?.json).toEqual({ filters: { video_ids: [BIG] } });
	});

	it("gives an all-null record for a publish: id and an id TikTok does not return, with one request", async () => {
		const { fake, ctx } = setup({
			metrics: { videos: { "7000000000000000001": { view_count: 9 } } },
		});
		const result = await tiktokAdapter.fetchPostMetrics(
			ctx,
			tiktokCred(),
			tiktokChannel,
			[
				"publish:v_pub_file~v2-1.700",
				"7000000000000000001",
				"7000000000000000002",
			],
		);
		expect(result.map((r) => [r.externalPostId, r.views])).toEqual([
			["publish:v_pub_file~v2-1.700", null],
			["7000000000000000001", 9],
			["7000000000000000002", null],
		]);
		expect(result[0]).toMatchObject({
			likes: null,
			comments: null,
			shares: null,
		});
		expect(fake.videoQueries()).toEqual([
			["7000000000000000001", "7000000000000000002"],
		]);
	});

	it("makes no request when every id is a publish: id", async () => {
		const { fake, ctx } = setup();
		const result = await tiktokAdapter.fetchPostMetrics(
			ctx,
			tiktokCred(),
			tiktokChannel,
			["publish:a", "publish:b"],
		);
		expect(result).toHaveLength(2);
		expect(fake.calls).toHaveLength(0);
	});

	it("returns one record for a repeated id and an empty list for no ids", async () => {
		const { ctx } = setup({
			metrics: { videos: { [BIG]: { view_count: 3 } } },
		});
		const twice = await tiktokAdapter.fetchPostMetrics(
			ctx,
			tiktokCred(),
			tiktokChannel,
			[BIG, BIG],
		);
		expect(twice).toHaveLength(1);
		expect(
			await tiktokAdapter.fetchPostMetrics(
				ctx,
				tiktokCred(),
				tiktokChannel,
				[],
			),
		).toEqual([]);
	});

	it("keeps ids above 2^53 exact when TikTok sends them as numbers", async () => {
		const { ctx } = setup({
			metrics: {
				videosRaw: `[{"id":${BIG},"view_count":7,"like_count":1,"comment_count":0,"share_count":0},{"id":9999999999999999999,"view_count":1}]`,
			},
		});
		const result = await tiktokAdapter.fetchPostMetrics(
			ctx,
			tiktokCred(),
			tiktokChannel,
			[BIG],
		);
		expect(result).toHaveLength(1);
		expect(result[0]?.externalPostId).toBe(BIG);
		expect(result[0]?.views).toBe(7);
	});

	it("gives null for a count that is missing or not a whole number", async () => {
		const { ctx } = setup({
			metrics: {
				videosRaw: `[{"id":${BIG},"view_count":-4,"like_count":"x"}]`,
			},
		});
		const [record] = await tiktokAdapter.fetchPostMetrics(
			ctx,
			tiktokCred(),
			tiktokChannel,
			[BIG],
		);
		expect(record).toMatchObject({
			views: null,
			likes: null,
			comments: null,
			shares: null,
		});
	});

	it("treats an answer with no videos list as no public posts", async () => {
		const fakeFetch = (async () =>
			new Response('{"data":{},"error":{"code":"ok"}}', {
				status: 200,
			})) as unknown as typeof fetch;
		const [record] = await tiktokAdapter.fetchPostMetrics(
			tiktokCtx({ fetch: fakeFetch }),
			tiktokCred(),
			tiktokChannel,
			[BIG],
		);
		expect(record?.views).toBeNull();
	});

	it("maps a 401 to ReconnectNeededError, a 429 to RetryableError and a 400 to PermanentError", async () => {
		const run = (status: number, code: string) =>
			tiktokAdapter.fetchPostMetrics(
				setup({ metrics: { videoQueryFailure: { status, code } } }).ctx,
				tiktokCred(),
				tiktokChannel,
				[BIG],
			);
		await expect(run(401, "access_token_invalid")).rejects.toBeInstanceOf(
			ReconnectNeededError,
		);
		await expect(run(429, "rate_limit_exceeded")).rejects.toBeInstanceOf(
			RetryableError,
		);
		await expect(run(400, "invalid_params")).rejects.toBeInstanceOf(
			PermanentError,
		);
	});
});

describe("fetchAccountMetrics", () => {
	it("gives followers from follower_count and null audience", async () => {
		const { fake, ctx } = setup({ metrics: { followerCount: 1234 } });
		const result = await tiktokAdapter.fetchAccountMetrics(
			ctx,
			tiktokCred(),
			tiktokChannel,
		);
		expect(result).toEqual({ followers: 1234, audience: null });
		const call = fake.calls[0];
		expect(call?.method).toBe("GET");
		expect(call?.search).toBe("fields=follower_count");
	});

	it("gives followers null when TikTok sends no count", async () => {
		const { ctx } = setup();
		expect(
			await tiktokAdapter.fetchAccountMetrics(ctx, tiktokCred(), tiktokChannel),
		).toEqual({ followers: null, audience: null });
	});

	it("maps a 401 to ReconnectNeededError", async () => {
		const fake = createFakeTikTok();
		const ctx = tiktokCtx({ fetch: fake.fetch });
		await expect(
			tiktokAdapter.fetchAccountMetrics(ctx, tiktokCred(), tiktokChannel),
		).rejects.toBeInstanceOf(ReconnectNeededError);
	});

	it("maps a 5xx to RetryableError", async () => {
		const ctx = tiktokCtx({
			fetch: createFakeTikTok({
				otherTokens: FAKE_TIKTOK_ACCOUNT_1,
				userInfoStatus: 503,
			}).fetch,
		});
		await expect(
			tiktokAdapter.fetchAccountMetrics(ctx, tiktokCred(), tiktokChannel),
		).rejects.toBeInstanceOf(RetryableError);
	});
});
