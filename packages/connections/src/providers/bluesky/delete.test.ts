import { describe, expect, it } from "vitest";
import { PermanentError, UnknownOutcomeError } from "../../errors";
import { deletePost, rkeyOfPostId } from "./delete";
import { createFakePds } from "./fake-pds";
import { BLUESKY_DID, blueskyCred, blueskyCtx } from "./test-support";

const URI = `at://${BLUESKY_DID}/app.bsky.feed.post/3kabcdefghijk`;

function seeded() {
	const fake = createFakePds();
	fake.records.set(URI, { rkey: "3kabcdefghijk", value: {} });
	return fake;
}

describe("rkeyOfPostId", () => {
	it("takes the key from the post URI", () => {
		expect(rkeyOfPostId(URI, BLUESKY_DID)).toBe("3kabcdefghijk");
	});

	it("refuses a URI of another account, another collection or a longer path", () => {
		for (const bad of [
			"at://did:plc:other0000000000000000000/app.bsky.feed.post/abc",
			`at://${BLUESKY_DID}/app.bsky.feed.like/abc`,
			`at://${BLUESKY_DID}/app.bsky.feed.post/abc/extra`,
			`at://${BLUESKY_DID}/app.bsky.feed.post/`,
			"..",
		]) {
			expect(() => rkeyOfPostId(bad, BLUESKY_DID)).toThrow(PermanentError);
		}
	});
});

describe("deletePost", () => {
	it("calls deleteRecord for the account and the key, and the record is gone", async () => {
		const fake = seeded();
		const bodies: unknown[] = [];
		const watching = ((input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			if (request.url.endsWith("deleteRecord")) {
				return request
					.clone()
					.json()
					.then((body) => {
						bodies.push(body);
						return fake.fetch(request);
					});
			}
			return fake.fetch(request);
		}) as typeof fetch;
		await deletePost(blueskyCtx({ fetch: watching }), blueskyCred(), URI);
		// The first try may be answered with a DPoP nonce challenge and sent again.
		expect(bodies.length).toBeGreaterThan(0);
		for (const body of bodies) {
			expect(body).toEqual({
				repo: BLUESKY_DID,
				collection: "app.bsky.feed.post",
				rkey: "3kabcdefghijk",
			});
		}
		expect(fake.records.has(URI)).toBe(false);
	});

	it("treats a record that is already gone as deleted (400 RecordNotFound, 404 and 200)", async () => {
		const fake = createFakePds();
		await deletePost(blueskyCtx({ fetch: fake.fetch }), blueskyCred(), URI);
		for (const answer of [
			() => new Response("{}", { status: 404 }),
			() => Response.json({ ok: true }),
		]) {
			const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
				const request = new Request(input, init);
				return request.url.endsWith("deleteRecord")
					? Promise.resolve(answer())
					: fake.fetch(request);
			}) as typeof fetch;
			await deletePost(blueskyCtx({ fetch: fetcher }), blueskyCred(), URI);
		}
	});

	it("a 400 that does not name a missing record is a PermanentError", async () => {
		const fake = seeded();
		const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			return request.url.endsWith("deleteRecord")
				? Promise.resolve(
						Response.json({ error: "InvalidRequest" }, { status: 400 }),
					)
				: fake.fetch(request);
		}) as typeof fetch;
		await expect(
			deletePost(blueskyCtx({ fetch: fetcher }), blueskyCred(), URI),
		).rejects.toBeInstanceOf(PermanentError);
	});

	it("a lost answer is UnknownOutcome", async () => {
		const fake = seeded();
		const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			return request.url.endsWith("deleteRecord")
				? Promise.reject(new TypeError("fetch failed"))
				: fake.fetch(request);
		}) as typeof fetch;
		await expect(
			deletePost(blueskyCtx({ fetch: fetcher }), blueskyCred(), URI),
		).rejects.toBeInstanceOf(UnknownOutcomeError);
	});

	it("never sends a refresh request: a rejected token is ReconnectNeeded", async () => {
		const fake = seeded();
		const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			return request.url.endsWith("deleteRecord")
				? Promise.resolve(
						new Response("{}", {
							status: 401,
							headers: { "www-authenticate": 'DPoP error="invalid_token"' },
						}),
					)
				: fake.fetch(request);
		}) as typeof fetch;
		const error = await deletePost(
			blueskyCtx({ fetch: fetcher }),
			blueskyCred(),
			URI,
		).catch((e: unknown) => e);
		expect((error as Error).name).toBe("ReconnectNeededError");
		expect(fake.calls.some((call) => call.url.endsWith("/oauth/token"))).toBe(
			false,
		);
	});
});
