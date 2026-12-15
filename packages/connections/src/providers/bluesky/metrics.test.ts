import { describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import { createFakePds } from "./fake-pds";
import { fetchAccountMetrics, fetchPostMetrics } from "./metrics";
import { BLUESKY_DID, blueskyCred, blueskyCtx } from "./test-support";

const uriOf = (n: number) => `at://${BLUESKY_DID}/app.bsky.feed.post/post${n}`;

describe("fetchPostMetrics", () => {
	it("asks 25 posts at a time, sums reposts and quotes, and leaves views null", async () => {
		const uris = Array.from({ length: 60 }, (_, n) => uriOf(n));
		const posts = Object.fromEntries(
			uris
				.filter((_, n) => n !== 7)
				.map((uri, n) => [
					uri,
					{ likeCount: n, replyCount: 2, repostCount: 3, quoteCount: 4 },
				]),
		);
		const fake = createFakePds(undefined, { appview: { posts } });
		const result = await fetchPostMetrics(
			blueskyCtx({ fetch: fake.fetch }),
			blueskyCred(),
			uris,
		);
		expect(fake.appview).toHaveLength(3);
		expect(
			fake.appview.map(
				(call) => new URL(call.url).searchParams.getAll("uris").length,
			),
		).toEqual([25, 25, 10]);
		expect(result.map((entry) => entry.externalPostId)).toEqual(uris);
		expect(result[0]).toEqual({
			externalPostId: uris[0],
			views: null,
			likes: 0,
			comments: 2,
			shares: 7,
			watchMinutes: null,
			averageViewSeconds: null,
			averageViewPercent: null,
		});
		expect(result[59]?.likes).toBe(58);
	});

	it("returns null counts for a post the AppView does not return", async () => {
		const fake = createFakePds(undefined, {
			appview: { posts: { [uriOf(1)]: { likeCount: 5 } } },
		});
		const result = await fetchPostMetrics(
			blueskyCtx({ fetch: fake.fetch }),
			blueskyCred(),
			[uriOf(1), uriOf(2)],
		);
		expect(result[0]).toMatchObject({ likes: 5, comments: 0, shares: 0 });
		expect(result[1]).toEqual({
			externalPostId: uriOf(2),
			views: null,
			likes: null,
			comments: null,
			shares: null,
			watchMinutes: null,
			averageViewSeconds: null,
			averageViewPercent: null,
		});
	});

	it("makes no call for no posts and asks once for a repeated post", async () => {
		const fake = createFakePds(undefined, {
			appview: { posts: { [uriOf(1)]: { likeCount: 1 } } },
		});
		const ctx = blueskyCtx({ fetch: fake.fetch });
		expect(await fetchPostMetrics(ctx, blueskyCred(), [])).toEqual([]);
		expect(fake.appview).toHaveLength(0);
		const twice = await fetchPostMetrics(ctx, blueskyCred(), [
			uriOf(1),
			uriOf(1),
		]);
		expect(twice.map((entry) => entry.likes)).toEqual([1, 1]);
		expect(fake.appview).toHaveLength(1);
	});

	it("sends no Authorization or DPoP header and never touches the token endpoint", async () => {
		const fake = createFakePds();
		await fetchPostMetrics(blueskyCtx({ fetch: fake.fetch }), blueskyCred(), [
			uriOf(1),
		]);
		expect(fake.appview.length).toBeGreaterThan(0);
		expect(fake.appview.every((call) => !call.authenticated)).toBe(true);
		expect(fake.calls).toEqual([]);
	});

	it("works with an access token that has expired", async () => {
		const fake = createFakePds();
		const ctx = blueskyCtx({
			fetch: fake.fetch,
			now: () => new Date("2099-01-01T00:00:00Z"),
		});
		await expect(
			fetchPostMetrics(ctx, blueskyCred(), [uriOf(1)]),
		).resolves.toHaveLength(1);
	});

	it("types the failures of the AppView", async () => {
		const run = (status: number) =>
			fetchPostMetrics(
				blueskyCtx({
					fetch: createFakePds(undefined, { appview: { status } }).fetch,
				}),
				blueskyCred(),
				[uriOf(1)],
			);
		await expect(run(401)).rejects.toBeInstanceOf(ReconnectNeededError);
		await expect(run(429)).rejects.toBeInstanceOf(RetryableError);
		await expect(run(502)).rejects.toBeInstanceOf(RetryableError);
		await expect(run(400)).rejects.toBeInstanceOf(PermanentError);
	});

	it("gives a PermanentError for an answer it cannot read", async () => {
		const ctx = blueskyCtx({
			fetch: (async () => Response.json({ posts: "no" })) as typeof fetch,
		});
		await expect(
			fetchPostMetrics(ctx, blueskyCred(), [uriOf(1)]),
		).rejects.toBeInstanceOf(PermanentError);
		const text = blueskyCtx({
			fetch: (async () => new Response("<html>")) as typeof fetch,
		});
		await expect(
			fetchPostMetrics(text, blueskyCred(), [uriOf(1)]),
		).rejects.toBeInstanceOf(PermanentError);
	});
});

describe("fetchAccountMetrics", () => {
	it("returns the follower count and no audience", async () => {
		const fake = createFakePds(undefined, {
			appview: { followers: { [BLUESKY_DID]: 321 } },
		});
		const result = await fetchAccountMetrics(
			blueskyCtx({ fetch: fake.fetch }),
			blueskyCred(),
		);
		expect(result).toEqual({ followers: 321, audience: null });
		expect(fake.appview).toHaveLength(1);
		expect(fake.appview[0]?.authenticated).toBe(false);
		expect(new URL(fake.appview[0]?.url ?? "").searchParams.get("actor")).toBe(
			BLUESKY_DID,
		);
	});

	it("gives null followers when the profile has no count", async () => {
		const ctx = blueskyCtx({
			fetch: (async () => Response.json({ did: BLUESKY_DID })) as typeof fetch,
		});
		expect(await fetchAccountMetrics(ctx, blueskyCred())).toEqual({
			followers: null,
			audience: null,
		});
	});

	it("types the failures of the AppView", async () => {
		const run = (status: number) =>
			fetchAccountMetrics(
				blueskyCtx({
					fetch: createFakePds(undefined, { appview: { status } }).fetch,
				}),
				blueskyCred(),
			);
		await expect(run(429)).rejects.toBeInstanceOf(RetryableError);
		await expect(run(404)).rejects.toBeInstanceOf(PermanentError);
	});
});
