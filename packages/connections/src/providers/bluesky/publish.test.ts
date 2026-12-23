import { describe, expect, it } from "vitest";
import type { Cred } from "../../contract/types";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import { createFakePds, type FakePdsOptions } from "./fake-pds";
import { processingSchedule, publish } from "./publish";
import {
	BLUESKY_DID,
	blueskyCred,
	blueskyCtx,
	blueskyPublishInput,
	blueskySecret,
	fakeVideoSource,
	streamedVideoSource,
} from "./test-support";
import { tidOf } from "./tid";

type Fetch = typeof fetch;
type Failure = "network" | 401 | 429 | 500 | 503 | 400;

const POST_URI_PREFIX = `at://${BLUESKY_DID}/app.bsky.feed.post/`;

/** The fake world with the calls whose URL path matches answered with a fault. */
function faulty(
	base: Fetch,
	path: string,
	failure: Failure,
	active: () => boolean = () => true,
): Fetch {
	return ((input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (!url.pathname.endsWith(path)) return base(input, init);
		if (!active()) return base(input, init);
		if (failure === "network")
			return Promise.reject(new TypeError("fetch failed"));
		return Promise.resolve(
			new Response("{}", {
				status: failure,
				headers: failure === 429 ? { "retry-after": "7" } : {},
			}),
		);
	}) as Fetch;
}

function world(options: FakePdsOptions = {}) {
	const fake = createFakePds(undefined, options);
	const steps: string[] = [];
	const sleeps: Array<[string, number]> = [];
	const ctx = (overrides: Parameters<typeof blueskyCtx>[0] = {}) =>
		blueskyCtx({
			fetch: fake.fetch,
			step: async (name, fn) => {
				steps.push(name);
				return fn();
			},
			sleep: async (name, seconds) => {
				sleeps.push([name, seconds]);
			},
			...overrides,
		});
	return { fake, steps, sleeps, ctx };
}

const thrown = (run: () => Promise<unknown>) =>
	run().then(
		() => undefined,
		(error: unknown) => error,
	);

describe("publish", () => {
	it("runs limits, upload, two processing polls and post, and returns the at:// URI and the bsky.app URL", async () => {
		const { fake, steps, sleeps, ctx } = world({
			video: { states: ["pending", "completed"] },
		});
		const input = blueskyPublishInput("key-1", {
			video: fakeVideoSource(new Uint8Array([1, 2, 3, 4, 5, 6]), {
				width: 1080,
				height: 1920,
			}),
			caption: "Hello Bluesky",
			options: { altText: "A cat on a desk" },
		});
		const result = await publish(ctx(), input, blueskyCred());
		const rkey = await tidOf("key-1");
		expect(result).toEqual({
			externalPostId: `${POST_URI_PREFIX}${rkey}`,
			url: `https://bsky.app/profile/${BLUESKY_DID}/post/${rkey}`,
		});
		expect(steps).toEqual([
			"limits",
			"upload",
			"processing 1",
			"processing 2",
			"post",
		]);
		expect(sleeps.map(([, seconds]) => seconds)).toEqual([5, 15]);
		expect(fake.video.uploads).toHaveLength(1);
		expect(fake.video.uploads[0]).toMatchObject({
			did: BLUESKY_DID,
			bytes: 6,
			contentLength: "6",
			contentType: "video/mp4",
			claims: {
				iss: BLUESKY_DID,
				aud: "did:web:pds.example.test",
				lxm: "com.atproto.repo.uploadBlob",
			},
		});
		expect(fake.records.size).toBe(1);
		expect(fake.records.get(`${POST_URI_PREFIX}${rkey}`)?.value).toMatchObject({
			$type: "app.bsky.feed.post",
			text: "Hello Bluesky",
			facets: [],
			embed: {
				$type: "app.bsky.embed.video",
				alt: "A cat on a desk",
				aspectRatio: { width: 1080, height: 1920 },
				video: { $type: "blob", mimeType: "video/mp4", size: 6 },
			},
		});
	});

	it("omits alt text and aspect ratio when there are none", async () => {
		const { fake, ctx } = world();
		await publish(
			ctx(),
			blueskyPublishInput("key-2", {
				video: fakeVideoSource(undefined, { width: 0, height: 0 }),
			}),
			blueskyCred(),
		);
		const record = [...fake.records.values()][0]?.value as {
			embed: Record<string, unknown>;
		};
		expect(record.embed).not.toHaveProperty("alt");
		expect(record.embed).not.toHaveProperty("aspectRatio");
	});

	it("streams a 5 MB body with a Content-Length that matches the bytes received", async () => {
		const { fake, ctx } = world();
		const size = 5 * 1024 * 1024;
		await publish(
			ctx(),
			blueskyPublishInput("key-3", { video: streamedVideoSource(size) }),
			blueskyCred(),
		);
		expect(fake.video.uploads[0]).toMatchObject({
			bytes: size,
			contentLength: String(size),
		});
	});

	it("asks for a service token for each use and never keeps one in a step result", async () => {
		const results: unknown[] = [];
		const { fake, ctx } = world();
		await publish(
			ctx({
				step: async (_name, fn) => {
					const value = await fn();
					results.push(value);
					return value;
				},
			}),
			blueskyPublishInput("key-4"),
			blueskyCred(),
		);
		expect(
			fake.calls.filter((call) => call.url.includes("getServiceAuth")),
		).toHaveLength(2);
		expect(JSON.stringify(results)).not.toContain("service-token");
		expect(JSON.stringify(results)).not.toContain("access-token-value");
	});

	it("uses the job Bluesky names when it already has the video (409)", async () => {
		const { fake, ctx } = world({ video: { alreadyExists: true } });
		const result = await publish(
			ctx(),
			blueskyPublishInput("key-5"),
			blueskyCred(),
		);
		expect(result.externalPostId).toContain(POST_URI_PREFIX);
		expect(fake.video.polls).toEqual(["job-1"]);
	});
});

describe("facets in the record", () => {
	it("sends the links and tags of the caption with byte offsets", async () => {
		const { fake, ctx } = world();
		const caption = "🎉 See https://example.com/a?b=1. #café @ada.bsky.social";
		await publish(
			ctx(),
			blueskyPublishInput("facets-1", { caption }),
			blueskyCred(),
		);
		const record = [...fake.records.values()][0]?.value as {
			text: string;
			facets: Array<{
				index: { byteStart: number; byteEnd: number };
				features: unknown[];
			}>;
		};
		const data = new TextEncoder().encode(record.text);
		expect(
			record.facets.map((facet) => [
				new TextDecoder().decode(
					data.slice(facet.index.byteStart, facet.index.byteEnd),
				),
				facet.features,
			]),
		).toEqual([
			[
				"https://example.com/a?b=1",
				[
					{
						$type: "app.bsky.richtext.facet#link",
						uri: "https://example.com/a?b=1",
					},
				],
			],
			["#café", [{ $type: "app.bsky.richtext.facet#tag", tag: "café" }]],
		]);
	});
});

describe("limits and processing", () => {
	it("canUpload false gives a PermanentError with Bluesky's message and no upload call", async () => {
		const { fake, ctx } = world({
			video: { canUpload: false, limitsMessage: "Verify your email first." },
		});
		const error = await thrown(() =>
			publish(ctx(), blueskyPublishInput("limit-1"), blueskyCred()),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(
			"Verify your email first.",
		);
		expect(fake.video.uploads).toHaveLength(0);
		expect(fake.records.size).toBe(0);
	});

	it("JOB_STATE_FAILED gives a PermanentError with the job's message and no post", async () => {
		const { fake, ctx } = world({
			video: {
				states: ["pending", "failed"],
				failMessage: "Unsupported codec.",
			},
		});
		const error = await thrown(() =>
			publish(ctx(), blueskyPublishInput("job-1"), blueskyCred()),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe("Unsupported codec.");
		expect(fake.records.size).toBe(0);
	});

	it("treats an unknown job state as not finished and keeps polling", async () => {
		const { fake, ctx } = world({
			video: { states: ["unknown", "unknown", "completed"] },
		});
		await publish(ctx(), blueskyPublishInput("job-2"), blueskyCred());
		expect(fake.video.polls).toHaveLength(3);
		expect(fake.records.size).toBe(1);
	});

	it("sleeps 5, 15 and 30 seconds, then 60, for 30 minutes at most, then gives up", async () => {
		const schedule = processingSchedule();
		expect(schedule.slice(0, 5)).toEqual([5, 15, 30, 60, 60]);
		const total = schedule.reduce((sum, seconds) => sum + seconds, 0);
		expect(total).toBeLessThanOrEqual(30 * 60);
		expect(total).toBeGreaterThan(29 * 60);

		const { fake, sleeps, ctx } = world({ video: { states: ["pending"] } });
		const error = await thrown(() =>
			publish(ctx(), blueskyPublishInput("job-3"), blueskyCred()),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect(sleeps.map(([, seconds]) => seconds)).toEqual(schedule);
		expect(fake.video.polls).toHaveLength(schedule.length);
		expect(fake.records.size).toBe(0);
	});
});

describe("the post step", () => {
	it("creates one record when the step runs twice because the first answer was lost", async () => {
		const { fake, ctx } = world({ loseCreateAnswers: 1 });
		let postAttempts = 0;
		const retrying = ctx({
			step: async (name, fn) => {
				if (name === "post") postAttempts += 1;
				try {
					return await fn();
				} catch (error) {
					if (error instanceof RetryableError) {
						postAttempts += 1;
						return fn();
					}
					throw error;
				}
			},
		});
		const result = await publish(
			retrying,
			blueskyPublishInput("dup-1"),
			blueskyCred(),
		);
		expect(fake.records.size).toBe(1);
		expect(result.externalPostId).toBe(
			`${POST_URI_PREFIX}${await tidOf("dup-1")}`,
		);
		expect(postAttempts).toBe(2);
	});

	it("gives the same result when the whole publish runs again with the same key", async () => {
		const { fake, ctx } = world();
		const first = await publish(
			ctx(),
			blueskyPublishInput("dup-2"),
			blueskyCred(),
		);
		const second = await publish(
			ctx(),
			blueskyPublishInput("dup-2"),
			blueskyCred(),
		);
		expect(second).toEqual(first);
		expect(fake.records.size).toBe(1);
	});

	it("a 400 with no record to read back is a PermanentError", async () => {
		const { ctx, fake } = world();
		const error = await thrown(() =>
			publish(
				ctx({ fetch: faulty(fake.fetch, "createRecord", 400) }),
				blueskyPublishInput("bad-1"),
				blueskyCred(),
			),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(
			"Bluesky refused the request.",
		);
	});

	it("a failure of the read-back is its own typed error", async () => {
		const { ctx, fake } = world({ loseCreateAnswers: 0 });
		const both = faulty(
			faulty(fake.fetch, "createRecord", 400),
			"getRecord",
			503,
		);
		const error = await thrown(() =>
			publish(
				ctx({ fetch: both }),
				blueskyPublishInput("bad-2"),
				blueskyCred(),
			),
		);
		expect(error).toBeInstanceOf(RetryableError);
	});
});

describe("upload refusals", () => {
	it("shows Bluesky's own message when the video service refuses the upload", async () => {
		const { fake, ctx } = world();
		const refusing = ((input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			if (url.pathname.endsWith("uploadVideo")) {
				return Promise.resolve(
					Response.json(
						{ error: "daily_limit", message: "You hit the daily video limit." },
						{ status: 400 },
					),
				);
			}
			return fake.fetch(input, init);
		}) as Fetch;
		const error = await thrown(() =>
			publish(
				ctx({ fetch: refusing }),
				blueskyPublishInput("up-1"),
				blueskyCred(),
			),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(
			"You hit the daily video limit.",
		);
	});

	it("a PermanentError thrown in the middle of the stream passes through", async () => {
		const gone = new PermanentError({
			message: "gone",
			userMessage: "The video is no longer in the library.",
		});
		const { ctx } = world();
		const error = await thrown(() =>
			publish(
				ctx(),
				blueskyPublishInput("up-2", {
					video: fakeVideoSource(undefined, {
						sizeBytes: 100,
						read: async () =>
							new ReadableStream<Uint8Array>({
								pull(controller) {
									controller.error(gone);
								},
							}),
					}),
				}),
				blueskyCred(),
			),
		);
		expect(error).toBe(gone);
	});
});

describe("a fresh credential for each signed step", () => {
	const staleCred = () => {
		const cred = blueskyCred();
		cred.secret.tokenSet.access_token = "stale-access-token";
		return cred;
	};

	it("signs limits, upload and post with the token ctx.freshCredential returns, not the one publish was given", async () => {
		const { fake, steps, ctx } = world({
			video: { states: ["pending", "completed"] },
		});
		const asked: string[] = [];
		const result = await publish(
			ctx({
				freshCredential: async <T>() => {
					asked.push(steps.at(-1) ?? "");
					return blueskyCred() as unknown as Cred<T>;
				},
			}),
			blueskyPublishInput("fresh-1"),
			staleCred(),
		);
		expect(result.externalPostId).toContain(POST_URI_PREFIX);
		expect(asked).toEqual(["limits", "upload", "post"]);
		expect(fake.records.size).toBe(1);
	});

	it("the stale token alone is refused, so the fresh one is what made the post work", async () => {
		const { fake, ctx } = world();
		const error = await thrown(() =>
			publish(ctx(), blueskyPublishInput("fresh-2"), staleCred()),
		);
		expect(error).toBeInstanceOf(ReconnectNeededError);
		expect(fake.records.size).toBe(0);
	});

	it("a sign-in that is gone before the post step ends the publish with ReconnectNeededError and no post", async () => {
		const { fake, steps, ctx } = world();
		const error = await thrown(() =>
			publish(
				ctx({
					freshCredential: async <T>() => {
						if (steps.includes("post")) {
							throw new ReconnectNeededError({ message: "gone" });
						}
						return blueskyCred() as unknown as Cred<T>;
					},
				}),
				blueskyPublishInput("fresh-3"),
				blueskyCred(),
			),
		);
		expect(error).toBeInstanceOf(ReconnectNeededError);
		expect(fake.records.size).toBe(0);
	});

	it("never sends a refresh request when the fresh credential is used", async () => {
		const { fake, ctx } = world();
		await publish(
			ctx({
				freshCredential: async <T>() => blueskyCred() as unknown as Cred<T>,
			}),
			blueskyPublishInput("fresh-4"),
			blueskyCred(),
		);
		expect(
			fake.calls.filter((call) => call.url.endsWith("/oauth/token")),
		).toEqual([]);
	});
});

describe("a token that ends before the post step", () => {
	it("is refused with RetryableError and nothing is posted", async () => {
		const { fake, steps, ctx } = world();
		const cred = blueskyCred();
		cred.secret.tokenSet.expires_at = new Date(
			Date.now() + 10 * 60_000,
		).toISOString();
		const error = await thrown(() =>
			publish(
				ctx({
					now: () =>
						new Date(Date.now() + (steps.includes("post") ? 11 * 60_000 : 0)),
				}),
				blueskyPublishInput("late-1"),
				cred,
			),
		);
		expect(error).toBeInstanceOf(RetryableError);
		expect(fake.records.size).toBe(0);
	});
});

describe("the video", () => {
	it("passes a PermanentError from video.read through unchanged", async () => {
		const gone = new PermanentError({
			message: "gone",
			userMessage: "The video is no longer in the library.",
		});
		const { fake, ctx } = world();
		const error = await thrown(() =>
			publish(
				ctx(),
				blueskyPublishInput("read-1", {
					video: fakeVideoSource(undefined, {
						read: async () => {
							throw gone;
						},
					}),
				}),
				blueskyCred(),
			),
		);
		expect(error).toBe(gone);
		expect(fake.video.uploads).toHaveLength(0);
	});

	it("rejects post options that are not valid before any call", async () => {
		const { fake, steps, ctx } = world();
		const error = await thrown(() =>
			publish(
				ctx(),
				blueskyPublishInput("opt-1", { options: { altText: 5 } }),
				blueskyCred(),
			),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect(steps).toEqual([]);
		expect(fake.calls).toHaveLength(0);
	});
});

const SECRET_TEXT = (): string[] => {
	const secret = blueskySecret();
	return [
		secret.tokenSet.access_token,
		secret.tokenSet.refresh_token ?? "",
		secret.dpopJwk.d ?? "",
		secret.did,
		"ada.bsky.social",
		"service-token",
	];
};

type Target = { step: string; path: string };

const TARGETS: Target[] = [
	{ step: "limits", path: "getServiceAuth" },
	{ step: "limits", path: "getUploadLimits" },
	{ step: "upload", path: "getServiceAuth" },
	{ step: "upload", path: "uploadVideo" },
	{ step: "processing", path: "getJobStatus" },
	{ step: "post", path: "createRecord" },
];

describe("per-step error table", () => {
	const cases: Array<{
		failure: Failure;
		expected: new (...args: never[]) => Error;
	}> = [
		{ failure: 401, expected: ReconnectNeededError },
		{ failure: 429, expected: RetryableError },
		{ failure: 500, expected: RetryableError },
		{ failure: 503, expected: RetryableError },
		{ failure: "network", expected: RetryableError },
		{ failure: 400, expected: PermanentError },
	];
	for (const target of TARGETS) {
		for (const { failure, expected } of cases) {
			it(`${target.step} (${target.path}): ${failure} gives ${expected.name}`, async () => {
				const { fake, steps, ctx } = world();
				const error = await thrown(() =>
					publish(
						ctx({
							fetch: faulty(fake.fetch, target.path, failure, () =>
								steps.some((name) => name.startsWith(target.step)),
							),
						}),
						blueskyPublishInput("table"),
						blueskyCred(),
					),
				);
				expect(error).toBeInstanceOf(expected);
				expect(steps.at(-1)?.startsWith(target.step)).toBe(true);
				for (const text of SECRET_TEXT()) {
					expect(String((error as Error).message)).not.toContain(text);
					if (error instanceof PermanentError) {
						expect(error.userMessage).not.toContain(text);
					}
				}
				if (failure === 429) {
					expect((error as RetryableError).retryAfterSeconds).toBe(7);
				}
				if (failure === 400 && target.step !== "post") {
					expect(fake.records.size).toBe(0);
				}
			});
		}
	}
});

describe("the saved session is never refreshed here", () => {
	it("a token near its end is refused before any call", async () => {
		const fake = createFakePds();
		const cred = blueskyCred();
		cred.secret.tokenSet.expires_at = new Date(
			Date.now() + 5_000,
		).toISOString();
		const error = await thrown(() =>
			publish(
				blueskyCtx({ fetch: fake.fetch }),
				blueskyPublishInput("fresh-1"),
				cred,
			),
		);
		expect(error).toBeInstanceOf(RetryableError);
		expect(fake.calls).toHaveLength(0);
	});

	it("a 401 invalid_token from the server gives ReconnectNeeded and no refresh request is sent", async () => {
		const { fake, ctx } = world();
		const rejecting = ((input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			if (url.pathname.endsWith("getServiceAuth")) {
				return Promise.resolve(
					new Response(JSON.stringify({ error: "InvalidToken" }), {
						status: 401,
						headers: { "www-authenticate": 'DPoP error="invalid_token"' },
					}),
				);
			}
			return fake.fetch(input, init);
		}) as Fetch;
		const error = await thrown(() =>
			publish(
				ctx({ fetch: rejecting }),
				blueskyPublishInput("fresh-2"),
				blueskyCred(),
			),
		);
		expect(error).toBeInstanceOf(ReconnectNeededError);
		expect(fake.calls.some((call) => call.url.endsWith("/oauth/token"))).toBe(
			false,
		);
	});

	it("sends every Bluesky call through the guarded fetch: a host that is not allowed is refused", async () => {
		const { fake, ctx } = world();
		const cred = blueskyCred();
		cred.secret.serverUrl = "https://127.0.0.1/";
		cred.secret.tokenSet.aud = "https://127.0.0.1/";
		const error = await thrown(() =>
			publish(ctx(), blueskyPublishInput("guard-1"), cred),
		);
		expect(error).toBeDefined();
		expect(fake.calls).toHaveLength(0);
		expect(fake.video.uploads).toHaveLength(0);
	});
});
