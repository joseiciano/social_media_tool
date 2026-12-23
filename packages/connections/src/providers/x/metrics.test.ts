import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import { xAdapter } from "./adapter";
import { createFakeX, type FakeXReads } from "./fake-x";
import { secondsUntilNextMonth } from "./spend";
import { xChannel, xCred, xCtx } from "./test-support";

const KV = env.HEARTBEAT_KV;
const DEC = new Date("2026-12-10T12:00:00Z");
const KEY = "x-spend:2026-12";

beforeEach(async () => {
	await KV.delete(KEY);
});
afterEach(async () => {
	await KV.delete(KEY);
});

const spent = async () => Number((await KV.get(KEY)) ?? 0);

function setup(reads: FakeXReads = {}, extra: { limit?: string } = {}) {
	const fake = createFakeX({ reads });
	const ctx = xCtx({
		env: {
			...env,
			...(extra.limit ? { X_MONTHLY_LIMIT_USD: extra.limit } : {}),
		},
		fetch: fake.fetch,
		now: () => DEC,
	});
	return { fake, ctx };
}

const posts = (ids: string[]) =>
	Object.fromEntries(
		ids.map((id, i) => [
			id,
			{
				impression_count: 100 + i,
				like_count: 10 + i,
				reply_count: 2,
				retweet_count: 3,
				quote_count: 1,
			},
		]),
	);

const ids = (count: number) =>
	Array.from({ length: count }, (_, i) => String(2000000000000 + i));

describe("fetchPostMetrics", () => {
	it("sends 150 ids as two requests of 100 and 50 and maps every post", async () => {
		const all = ids(150);
		const { fake, ctx } = setup({ posts: posts(all) });
		const result = await xAdapter.fetchPostMetrics?.(
			ctx,
			xCred(),
			xChannel,
			all,
		);
		const lookups = fake.calls.filter((call) => call.method === "GET");
		expect(lookups).toHaveLength(2);
		const asked = lookups.map(
			(call) => new URLSearchParams(call.search).get("ids")?.split(",") ?? [],
		);
		expect(asked.map((batch) => batch.length)).toEqual([100, 50]);
		expect(asked.flat()).toEqual(all);
		expect(new URLSearchParams(lookups[0]?.search).get("tweet.fields")).toBe(
			"public_metrics",
		);
		expect(lookups[0]?.authorization).toBe("Bearer fake-access-token-0");
		expect(result).toHaveLength(150);
		expect(result?.[0]).toEqual({
			externalPostId: all[0],
			views: 100,
			likes: 10,
			comments: 2,
			shares: 4,
			watchMinutes: null,
			averageViewSeconds: null,
			averageViewPercent: null,
		});
		expect(await spent()).toBe(150 * 5);
	});

	it("leaves out an id X does not return and keeps input order", async () => {
		const { ctx } = setup({ posts: posts(["30", "10"]) });
		const result = await xAdapter.fetchPostMetrics?.(ctx, xCred(), xChannel, [
			"10",
			"20",
			"30",
			"10",
		]);
		expect(result?.map((post) => post.externalPostId)).toEqual(["10", "30"]);
	});

	it("returns nothing when X answers with only an errors list, and ignores an id that was not asked", async () => {
		const only = createFakeX({ reads: { posts: {} } });
		const ctx = xCtx({ fetch: only.fetch, now: () => DEC });
		expect(
			await xAdapter.fetchPostMetrics?.(ctx, xCred(), xChannel, ["10"]),
		).toEqual([]);
		const extra = xCtx({
			now: () => DEC,
			fetch: (async () =>
				Response.json({
					data: [{ id: "99", public_metrics: { like_count: 1 } }],
					errors: [{ resource_id: "10", title: "Not Found Error" }],
				})) as typeof fetch,
		});
		expect(
			await xAdapter.fetchPostMetrics?.(extra, xCred(), xChannel, ["10"]),
		).toEqual([]);
	});

	it("makes no request for no ids", async () => {
		const { fake, ctx } = setup();
		expect(
			await xAdapter.fetchPostMetrics?.(ctx, xCred(), xChannel, []),
		).toEqual([]);
		expect(fake.calls).toEqual([]);
		expect(await spent()).toBe(0);
	});

	it("gives null for a count X leaves out, and null shares when neither retweets nor quotes are there", async () => {
		const { ctx } = setup({
			posts: { "10": { like_count: 5 }, "20": { quote_count: 2 } },
		});
		const result = await xAdapter.fetchPostMetrics?.(ctx, xCred(), xChannel, [
			"10",
			"20",
		]);
		expect(result?.[0]).toMatchObject({
			views: null,
			likes: 5,
			comments: null,
			shares: null,
		});
		expect(result?.[1]).toMatchObject({ likes: null, shares: 2 });
	});

	it("stops at 80% of the limit with RetryableError to next month and no request", async () => {
		await KV.put(KEY, "20000");
		const { fake, ctx } = setup();
		const error = await xAdapter
			.fetchPostMetrics?.(ctx, xCred(), xChannel, ["10"])
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(RetryableError);
		expect((error as RetryableError).retryAfterSeconds).toBe(
			secondsUntilNextMonth(DEC),
		);
		expect(fake.calls).toEqual([]);
	});

	it("still reads just under 80%", async () => {
		await KV.put(KEY, "19995");
		const { fake, ctx } = setup();
		await xAdapter.fetchPostMetrics?.(ctx, xCred(), xChannel, ["10"]);
		expect(fake.calls).toHaveLength(1);
		expect(await spent()).toBe(20000);
	});

	it("checks the limit again before the second request of a large batch", async () => {
		await KV.put(KEY, "19600");
		const all = ids(150);
		const { fake, ctx } = setup({ posts: posts(all) });
		await expect(
			xAdapter.fetchPostMetrics?.(ctx, xCred(), xChannel, all),
		).rejects.toBeInstanceOf(RetryableError);
		expect(fake.calls).toHaveLength(1);
	});

	it("makes a 401 a ReconnectNeededError and counts nothing", async () => {
		const { ctx } = setup({ postsStatus: 401 });
		await expect(
			xAdapter.fetchPostMetrics?.(ctx, xCred(), xChannel, ["10"]),
		).rejects.toBeInstanceOf(ReconnectNeededError);
		expect(await spent()).toBe(0);
	});

	it("makes a 429 a RetryableError and a 400 a PermanentError", async () => {
		await expect(
			xAdapter.fetchPostMetrics?.(
				setup({ postsStatus: 429 }).ctx,
				xCred(),
				xChannel,
				["10"],
			),
		).rejects.toBeInstanceOf(RetryableError);
		await expect(
			xAdapter.fetchPostMetrics?.(
				setup({ postsStatus: 400 }).ctx,
				xCred(),
				xChannel,
				["10"],
			),
		).rejects.toBeInstanceOf(PermanentError);
	});
});

describe("fetchAccountMetrics", () => {
	it("gives followers from followers_count, null audience, and adds 10", async () => {
		const { fake, ctx } = setup({ followers: 321 });
		const result = await xAdapter.fetchAccountMetrics?.(ctx, xCred(), xChannel);
		expect(result).toEqual({ followers: 321, audience: null });
		expect(fake.calls[0]?.url).toBe(
			"https://api.x.com/2/users/1000000000000000001",
		);
		expect(fake.calls[0]?.search).toBe("?user.fields=public_metrics");
		expect(await spent()).toBe(10);
	});

	it("gives null followers when X sends no public_metrics", async () => {
		const { ctx } = setup({ followers: null });
		expect(
			await xAdapter.fetchAccountMetrics?.(ctx, xCred(), xChannel),
		).toEqual({ followers: null, audience: null });
	});

	it("stops at 80% with RetryableError to next month and no request", async () => {
		await KV.put(KEY, "20000");
		const { fake, ctx } = setup();
		const error = await xAdapter
			.fetchAccountMetrics?.(ctx, xCred(), xChannel)
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(RetryableError);
		expect((error as RetryableError).retryAfterSeconds).toBe(
			secondsUntilNextMonth(DEC),
		);
		expect(fake.calls).toEqual([]);
	});

	it("honors X_MONTHLY_LIMIT_USD for the 80% line", async () => {
		await KV.put(KEY, "800");
		const { fake, ctx } = setup({}, { limit: "1" });
		await expect(
			xAdapter.fetchAccountMetrics?.(ctx, xCred(), xChannel),
		).rejects.toBeInstanceOf(RetryableError);
		expect(fake.calls).toEqual([]);
	});

	it("makes a 401 a ReconnectNeededError", async () => {
		const { ctx } = setup({ userStatus: 401 });
		await expect(
			xAdapter.fetchAccountMetrics?.(ctx, xCred(), xChannel),
		).rejects.toBeInstanceOf(ReconnectNeededError);
	});
});

describe("deletePost", () => {
	it("sends DELETE to the post path with the bearer token and counts $0", async () => {
		const { fake, ctx } = setup();
		await xAdapter.deletePost?.(ctx, xCred(), xChannel, "1900000000000000009");
		expect(fake.calls).toHaveLength(1);
		expect(fake.calls[0]).toMatchObject({
			url: "https://api.x.com/2/tweets/1900000000000000009",
			method: "DELETE",
			authorization: "Bearer fake-access-token-0",
		});
		expect(await spent()).toBe(0);
	});

	it("makes a lost answer an UnknownOutcomeError after one request", async () => {
		const { fake, ctx } = setup({ deleteNetworkError: true });
		await expect(
			xAdapter.deletePost?.(ctx, xCred(), xChannel, "19"),
		).rejects.toBeInstanceOf(UnknownOutcomeError);
		expect(fake.calls).toHaveLength(1);
	});

	it("treats a post that is already gone (404) as deleted", async () => {
		const { ctx } = setup({ deleteStatus: 404 });
		await expect(
			xAdapter.deletePost?.(ctx, xCred(), xChannel, "19"),
		).resolves.toBeUndefined();
	});

	it("maps 401, 403 and 429", async () => {
		await expect(
			xAdapter.deletePost?.(
				setup({ deleteStatus: 401 }).ctx,
				xCred(),
				xChannel,
				"19",
			),
		).rejects.toBeInstanceOf(ReconnectNeededError);
		await expect(
			xAdapter.deletePost?.(
				setup({ deleteStatus: 403 }).ctx,
				xCred(),
				xChannel,
				"19",
			),
		).rejects.toBeInstanceOf(PermanentError);
		await expect(
			xAdapter.deletePost?.(
				setup({ deleteStatus: 429 }).ctx,
				xCred(),
				xChannel,
				"19",
			),
		).rejects.toBeInstanceOf(RetryableError);
	});

	it("keeps a path separator in an id out of the path", async () => {
		const { fake, ctx } = setup();
		await xAdapter.deletePost?.(ctx, xCred(), xChannel, "1/../users/me");
		expect(fake.calls[0]?.url).toBe(
			"https://api.x.com/2/tweets/1%2F..%2Fusers%2Fme",
		);
	});

	it("refuses an empty id without a request", async () => {
		const { fake, ctx } = setup();
		await expect(
			xAdapter.deletePost?.(ctx, xCred(), xChannel, ""),
		).rejects.toBeInstanceOf(PermanentError);
		expect(fake.calls).toEqual([]);
	});
});
