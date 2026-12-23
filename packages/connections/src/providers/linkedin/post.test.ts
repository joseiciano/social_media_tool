import { describe, expect, it } from "vitest";
import type { PublishCtx } from "../../contract/types";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import { linkedinAdapter } from "./adapter";
import {
	createFakeLinkedin,
	FAKE_POST_URN,
	FAKE_VIDEO_URN,
	type FakeLinkedinOptions,
} from "./fake-linkedin";
import {
	LINKEDIN_MEMBER_ID,
	linkedinChannel,
	linkedinCred,
	linkedinCtx,
	linkedinPublishInput,
} from "./test-support";
import { LINKEDIN_VERSION } from "./version";

const NOW = new Date("2026-12-10T18:00:00.000Z");
const MIDNIGHT_SECONDS = 6 * 3600;

function setup(
	options: FakeLinkedinOptions = {},
	overrides: Partial<PublishCtx> = {},
) {
	const fake = createFakeLinkedin({
		otherTokens: { sub: LINKEDIN_MEMBER_ID, name: "Fake Member" },
		...options,
	});
	const logs: string[] = [];
	const ctx = linkedinCtx({
		fetch: fake.fetch,
		now: () => NOW,
		log: (...args: unknown[]) => {
			logs.push(JSON.stringify(args));
		},
		...overrides,
	});
	return { fake, ctx, logs };
}

async function outcome(call: Promise<unknown>): Promise<unknown> {
	try {
		return await call;
	} catch (error) {
		return error;
	}
}

function publishWith(
	ctx: PublishCtx,
	extra: Parameters<typeof linkedinPublishInput>[1] = {},
) {
	return linkedinAdapter.publish(
		ctx,
		linkedinPublishInput("key", extra),
		linkedinCred(),
	);
}

describe("post step", () => {
	it("sends author, escaped commentary, PUBLIC, MAIN_FEED, the video and the title, and returns the URN and URL", async () => {
		const { fake, ctx } = setup();
		const caption = "#tag (a) *b*";
		const result = await publishWith(ctx, {
			caption,
			options: { title: "My video" },
		});

		expect(result).toEqual({
			externalPostId: FAKE_POST_URN,
			url: `https://www.linkedin.com/feed/update/${FAKE_POST_URN}/`,
		});
		const call = fake.calls.find((c) => c.url.endsWith("/rest/posts"));
		expect(call?.method).toBe("POST");
		expect(call?.headers.get("linkedin-version")).toBe(LINKEDIN_VERSION);
		expect(call?.headers.get("x-restli-protocol-version")).toBe("2.0.0");
		expect(call?.redirect).toBe("manual");
		expect(call?.json).toMatchObject({
			author: `urn:li:person:${LINKEDIN_MEMBER_ID}`,
			commentary: "\\#tag \\(a\\) \\*b\\*",
			visibility: "PUBLIC",
			distribution: { feedDistribution: "MAIN_FEED" },
			content: { media: { id: FAKE_VIDEO_URN, title: "My video" } },
			lifecycleState: "PUBLISHED",
		});
		expect(caption).toBe("#tag (a) *b*");
	});

	it.each([[{}], [{ title: "" }], [{ title: "   " }]])(
		"sends no title for %j",
		async (options) => {
			const { fake, ctx } = setup();
			await publishWith(ctx, { options });
			const call = fake.calls.find((c) => c.url.endsWith("/rest/posts"));
			expect(call?.json).toMatchObject({
				content: { media: { id: FAKE_VIDEO_URN } },
			});
			expect(JSON.stringify(call?.json)).not.toContain('"title"');
		},
	);

	it("reads the id from x-restli-id whatever the header case", async () => {
		const { ctx } = setup();
		const original = ctx.fetch;
		ctx.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const response = await original(input, init);
			if (
				!(input instanceof Request ? input.url : String(input)).endsWith(
					"/rest/posts",
				)
			) {
				return response;
			}
			return new Response(null, {
				status: 201,
				headers: { "X-RestLi-Id": FAKE_POST_URN },
			});
		}) as typeof fetch;
		expect((await publishWith(ctx)) as unknown).toMatchObject({
			externalPostId: FAKE_POST_URN,
		});
	});

	it("uses a fresh token inside the post step", async () => {
		const { fake, ctx } = setup(
			{},
			{
				freshCredential: (async () =>
					linkedinCred({
						secret: { accessToken: "fresh-post-token" },
					})) as PublishCtx["freshCredential"],
			},
		);
		await publishWith(ctx);
		const call = fake.calls.find((c) => c.url.endsWith("/rest/posts"));
		expect(call?.authorization).toBe("Bearer fresh-post-token");
	});

	it("a failure to read the credential is retryable and sends no post", async () => {
		const { fake, ctx } = setup(
			{},
			{
				freshCredential: (async () => {
					throw new Error("database down");
				}) as PublishCtx["freshCredential"],
			},
		);
		const error = await outcome(publishWith(ctx));
		expect(error).toBeInstanceOf(RetryableError);
		expect(
			fake.calls.filter((c) => c.url.endsWith("/rest/posts")),
		).toHaveLength(0);
	});

	it("waits for AVAILABLE before it posts", async () => {
		const { fake, ctx } = setup({
			video: { statuses: ["PROCESSING", "AVAILABLE"] },
		});
		await publishWith(ctx);
		const order = fake.calls.map(
			(c) => `${c.method} ${new URL(c.url).pathname}`,
		);
		const postAt = order.indexOf("POST /rest/posts");
		const lastStatus = order.lastIndexOf(
			`GET /rest/videos/${encodeURIComponent(FAKE_VIDEO_URN)}`,
		);
		expect(postAt).toBeGreaterThan(lastStatus);
		expect(fake.statusCalls()).toBe(2);
	});
});

describe("post step errors", () => {
	const failures: [string, FakeLinkedinOptions["post"]][] = [
		["a 502", { create: () => new Response(null, { status: 502 }) }],
		["a 500", { create: () => new Response(null, { status: 500 }) }],
		["a network failure", { create: () => new TypeError("network down") }],
		[
			"a timeout",
			{ create: () => new DOMException("timed out", "TimeoutError") },
		],
		["a lost answer after the post was made", { lostAnswer: true }],
		["a 201 with no x-restli-id", { noId: true }],
	];

	it.each(failures)(
		"%s is UnknownOutcomeError and the fake saw one post request",
		async (_name, post) => {
			const { fake, ctx, logs } = setup({ post });
			const error = await outcome(publishWith(ctx));
			expect(error).toBeInstanceOf(UnknownOutcomeError);
			expect(
				fake.calls.filter((c) => c.url.endsWith("/rest/posts")),
			).toHaveLength(1);
			const text = `${(error as Error).message} ${logs.join(" ")}`;
			expect(text).not.toContain("fake-access-token");
			expect(text).not.toContain("dms-uploads");
		},
	);

	it("never sends the post again, even when the step runner retries retryable errors", async () => {
		const { fake, ctx } = setup({
			post: { create: () => new Response(null, { status: 503 }) },
		});
		ctx.step = async (_name, fn) => {
			for (let attempt = 0; ; attempt++) {
				try {
					return await fn();
				} catch (error) {
					if (!(error instanceof RetryableError) || attempt >= 3) throw error;
				}
			}
		};
		const error = await outcome(publishWith(ctx));
		expect(error).toBeInstanceOf(UnknownOutcomeError);
		expect(
			fake.calls.filter((c) => c.url.endsWith("/rest/posts")),
		).toHaveLength(1);
	});

	it("401 needs a reconnect", async () => {
		const { ctx } = setup({
			post: { create: () => new Response(null, { status: 401 }) },
		});
		expect(await outcome(publishWith(ctx))).toBeInstanceOf(
			ReconnectNeededError,
		);
	});

	it("429 waits until midnight UTC", async () => {
		const { ctx } = setup({
			post: { create: () => new Response(null, { status: 429 }) },
		});
		const error = await outcome(publishWith(ctx));
		expect(error).toBeInstanceOf(RetryableError);
		expect((error as RetryableError).retryAfterSeconds).toBe(MIDNIGHT_SECONDS);
	});

	it.each([400, 403, 422])(
		"%i is a PermanentError with a sentence",
		async (status) => {
			const { ctx } = setup({
				post: { create: () => new Response("bad", { status }) },
			});
			const error = await outcome(publishWith(ctx));
			expect(error).toBeInstanceOf(PermanentError);
			expect((error as PermanentError).userMessage).toMatch(/\.$/);
		},
	);
});

describe("deletePost", () => {
	const cred = linkedinCred();

	it("sends DELETE with the encoded URN and both version headers", async () => {
		const { fake, ctx } = setup();
		await linkedinAdapter.deletePost(ctx, cred, linkedinChannel, FAKE_POST_URN);
		const call = fake.calls[0];
		expect(call?.method).toBe("DELETE");
		expect(call?.url).toBe(
			`https://api.linkedin.com/rest/posts/${encodeURIComponent(FAKE_POST_URN)}`,
		);
		expect(call?.url).toContain("urn%3Ali%3Ashare%3A");
		expect(call?.headers.get("linkedin-version")).toBe(LINKEDIN_VERSION);
		expect(call?.headers.get("x-restli-protocol-version")).toBe("2.0.0");
		expect(call?.authorization).toBe("Bearer fake-access-token");
		expect(fake.deletions).toEqual([FAKE_POST_URN]);
	});

	it.each([204, 404])("%i counts as deleted", async (status) => {
		const { ctx } = setup({
			post: { remove: () => new Response(null, { status }) },
		});
		await expect(
			linkedinAdapter.deletePost(ctx, cred, linkedinChannel, FAKE_POST_URN),
		).resolves.toBeUndefined();
	});

	it("401, 429, 5xx, other 4xx and a lost answer map to typed errors", async () => {
		const run = (post: FakeLinkedinOptions["post"]) =>
			outcome(
				linkedinAdapter.deletePost(
					setup({ post }).ctx,
					cred,
					linkedinChannel,
					FAKE_POST_URN,
				),
			);
		expect(
			await run({ remove: () => new Response(null, { status: 401 }) }),
		).toBeInstanceOf(ReconnectNeededError);
		const limited = await run({
			remove: () => new Response(null, { status: 429 }),
		});
		expect((limited as RetryableError).retryAfterSeconds).toBe(
			MIDNIGHT_SECONDS,
		);
		expect(
			await run({ remove: () => new Response(null, { status: 503 }) }),
		).toBeInstanceOf(RetryableError);
		expect(
			await run({ remove: () => new Response(null, { status: 403 }) }),
		).toBeInstanceOf(PermanentError);
		expect(await run({ remove: () => new TypeError("down") })).toBeInstanceOf(
			UnknownOutcomeError,
		);
	});

	it("is enabled in the capabilities", () => {
		expect(linkedinAdapter.capabilities.deletePost).toBe(true);
	});
});
