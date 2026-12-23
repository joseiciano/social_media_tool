import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	PermanentError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import { xAdapter } from "./adapter";
import {
	createFakeX,
	FAKE_MEDIA_ID,
	FAKE_POST_ID,
	type FakeXOptions,
} from "./fake-x";
import { SEGMENT_BYTES } from "./media-upload";
import {
	GENERIC_PROCESSING_FAILURE,
	MAX_PROCESSING_SECONDS,
	PROCESSING_TIMEOUT_MESSAGE,
	processingWaitSeconds,
} from "./processing";
import {
	fakeVideoSource,
	patternBytes,
	recordingCtx,
	xCred,
	xPublishInput,
} from "./test-support";

const MIB = 1024 * 1024;
const DEC = new Date("2026-12-10T12:00:00Z");
const KEY = "x-spend:2026-12";
const KV = env.HEARTBEAT_KV;

beforeEach(async () => {
	await KV.delete(KEY);
});
afterEach(async () => {
	await KV.delete(KEY);
});

function run(
	media: FakeXOptions["media"] = {},
	size = 10 * MIB,
	overrides: Parameters<typeof recordingCtx>[0] = {},
) {
	const bytes = patternBytes(size);
	const fake = createFakeX({ media });
	const recorded = recordingCtx({
		fetch: fake.fetch,
		now: () => DEC,
		...overrides,
	});
	const input = xPublishInput("key", { video: fakeVideoSource(bytes) });
	return {
		fake,
		bytes,
		input,
		...recorded,
		publish: () => xAdapter.publish(recorded.ctx, input, xCred()),
	};
}

const tweets = (fake: ReturnType<typeof createFakeX>) =>
	fake.calls.filter((call) => call.url.endsWith("/2/tweets"));

describe("the steps", () => {
	it("runs initialize, append 1, finalize, processing 1..n and post for a 10 MiB video", async () => {
		const t = run({
			statuses: [
				{ state: "in_progress", check_after_secs: 2 },
				{ state: "succeeded" },
			],
		});
		const result = await t.publish();
		expect(t.ran).toEqual([
			"initialize",
			"append 1",
			"finalize",
			"processing 1",
			"processing 2",
			"post",
		]);
		expect(result).toEqual({
			externalPostId: FAKE_POST_ID,
			url: `https://x.com/firstaccount/status/${FAKE_POST_ID}`,
		});
		expect(t.sleeps.map((sleep) => sleep.name)).toEqual([
			"processing wait 1",
			"processing wait 2",
		]);
		const [initialize] = t.fake.calls;
		expect(initialize?.url).toBe("https://api.x.com/2/media/upload/initialize");
		expect(initialize?.json).toEqual({
			media_type: "video/mp4",
			total_bytes: 10 * MIB,
			media_category: "tweet_video",
		});
		const status = t.fake.calls.find((call) => call.method === "GET");
		expect(status?.search).toBe(`?command=STATUS&media_id=${FAKE_MEDIA_ID}`);
		expect(tweets(t.fake)[0]?.json).toEqual({
			text: "hello",
			media: { media_ids: [FAKE_MEDIA_ID] },
		});
	});

	it("sends a 40 MiB video in three append steps with every index once and every body equal to its slice", async () => {
		const t = run({ finalizeInfo: null }, 40 * MIB);
		await t.publish();
		expect(t.ran).toEqual([
			"initialize",
			"append 1",
			"append 2",
			"append 3",
			"finalize",
			"post",
		]);
		const segments = t.fake.calls.flatMap((call) =>
			call.segment ? [call.segment] : [],
		);
		expect(segments.map((segment) => segment.index)).toEqual([
			0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
		]);
		for (const { index, bytes } of segments) {
			const start = index * SEGMENT_BYTES;
			const slice = t.bytes.subarray(start, start + SEGMENT_BYTES);
			expect(bytes.byteLength).toBe(slice.byteLength);
			expect(bytes.every((value, i) => value === slice[i])).toBe(true);
		}
		const lastIndexes = t.ran.filter((name) => name.startsWith("append"));
		expect(lastIndexes).toHaveLength(3);
	});

	it("makes a 503 on one segment a RetryableError and resends that segment with the same index on replay", async () => {
		const t = run({ appendFailures: { 5: { status: 503 } } }, 40 * MIB);
		await expect(t.publish()).rejects.toBeInstanceOf(RetryableError);
		const before = t.fake.calls.flatMap((call) =>
			call.segment ? [call.segment.index] : [],
		);
		expect(before).toEqual([0, 1, 2, 3, 4, 5]);
		expect([...t.saved.keys()]).toEqual(["initialize", "append 1"]);

		const again = recordingCtx(
			{ fetch: t.fake.fetch, now: () => DEC },
			t.saved,
		);
		await xAdapter.publish(again.ctx, t.input, xCred());
		const after = t.fake.calls
			.flatMap((call) => (call.segment ? [call.segment.index] : []))
			.slice(before.length);
		expect(after).toEqual([4, 5, 6, 7, 8, 9]);
		expect(again.ran[0]).toBe("append 2");
	});

	it("reads one segment at a time and never past the end", async () => {
		const reads: Array<{ offset: number; length: number }> = [];
		const size = 9 * MIB;
		const base = fakeVideoSource(patternBytes(size));
		const video = {
			...base,
			read: async (range?: { offset: number; length: number }) => {
				if (range) reads.push(range);
				return base.read(range);
			},
		};
		const fake = createFakeX({ media: { finalizeInfo: null } });
		const { ctx } = recordingCtx({ fetch: fake.fetch, now: () => DEC });
		await xAdapter.publish(ctx, xPublishInput("k", { video }), xCred());
		expect(reads).toEqual([
			{ offset: 0, length: SEGMENT_BYTES },
			{ offset: SEGMENT_BYTES, length: SEGMENT_BYTES },
			{ offset: 2 * SEGMENT_BYTES, length: MIB },
		]);
	});

	it("skips processing when X returns no processing info", async () => {
		const t = run({ finalizeInfo: null });
		await t.publish();
		expect(t.ran).toEqual(["initialize", "append 1", "finalize", "post"]);
		expect(t.sleeps).toEqual([]);
	});

	it("counts only the post create, not the media calls", async () => {
		const t = run();
		await t.publish();
		expect(Number(await KV.get(KEY))).toBe(15);
	});
});

describe("waiting for processing", () => {
	it("waits 5 s, then grows by half to at most 60 s, and honors a longer check_after_secs", () => {
		const waits = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) =>
			processingWaitSeconds(n, null),
		);
		expect(waits).toEqual([5, 8, 12, 17, 26, 38, 57, 60, 60]);
		expect(processingWaitSeconds(1, 20)).toBe(20);
		expect(processingWaitSeconds(1, 1)).toBe(5);
		expect(processingWaitSeconds(1, 500)).toBe(60);
	});

	it("records those waits and stops with the 30 minute message when X never finishes", async () => {
		const t = run({
			finalizeInfo: { state: "pending", check_after_secs: 1 },
			statuses: [{ state: "in_progress", check_after_secs: 1 }],
		});
		const error = await t.publish().catch((e: unknown) => e);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(
			PROCESSING_TIMEOUT_MESSAGE,
		);
		const seconds = t.sleeps.map((sleep) => sleep.seconds);
		expect(seconds.slice(0, 5)).toEqual([5, 8, 12, 17, 26]);
		expect(Math.max(...seconds)).toBe(60);
		const total = seconds.reduce((sum, value) => sum + value, 0);
		expect(total).toBeLessThanOrEqual(MAX_PROCESSING_SECONDS);
		expect(total + 60).toBeGreaterThan(MAX_PROCESSING_SECONDS - 60);
		expect(tweets(t.fake)).toHaveLength(0);
	});

	it("maps a known failure code to a sentence", async () => {
		const t = run({
			statuses: [
				{
					state: "failed",
					error: { code: 1, name: "InvalidMedia", message: "secret body" },
				},
			],
		});
		const error = await t.publish().catch((e: unknown) => e);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(
			"X rejected this video file.",
		);
		expect(tweets(t.fake)).toHaveLength(0);
	});

	it("gives the generic sentence for an unknown code and logs the code, not the message", async () => {
		const logs: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
		const t = run(
			{
				statuses: [
					{
						state: "failed",
						error: { code: 77, name: "Weird", message: "private detail" },
					},
				],
			},
			10 * MIB,
			{ log: (msg, fields) => logs.push({ msg, fields }) },
		);
		const error = await t.publish().catch((e: unknown) => e);
		expect((error as PermanentError).userMessage).toBe(
			GENERIC_PROCESSING_FAILURE,
		);
		expect(logs).toContainEqual({
			msg: "x_media_processing_failed",
			fields: { code: 77, name: "Weird" },
		});
		expect(JSON.stringify(logs)).not.toContain("private detail");
	});

	it("fails at once when finalize already says failed", async () => {
		const t = run({
			finalizeInfo: { state: "failed", error: { name: "UnsupportedMedia" } },
		});
		await expect(t.publish()).rejects.toMatchObject({
			userMessage: "X does not support this video format.",
		});
		expect(t.sleeps).toEqual([]);
	});
});

describe("the post", () => {
	it("makes a create 503 an UnknownOutcomeError after exactly one create request", async () => {
		const t = run({ postStatus: 503 });
		await expect(t.publish()).rejects.toBeInstanceOf(UnknownOutcomeError);
		expect(tweets(t.fake)).toHaveLength(1);
		expect(await KV.get(KEY)).toBeNull();
	});

	it("makes an unreadable 201 answer an UnknownOutcomeError, because the post may exist", async () => {
		for (const postBody of ["not json", "{}"]) {
			const t = run({ postBody });
			await expect(t.publish()).rejects.toBeInstanceOf(UnknownOutcomeError);
			expect(tweets(t.fake)).toHaveLength(1);
		}
	});

	it("makes a create network failure an UnknownOutcomeError after exactly one create request", async () => {
		const t = run({ postNetworkError: true });
		await expect(t.publish()).rejects.toBeInstanceOf(UnknownOutcomeError);
		expect(tweets(t.fake)).toHaveLength(1);
	});

	it("makes a create 429 a RetryableError with the retry-after", async () => {
		const fake = createFakeX();
		const { ctx } = recordingCtx({
			now: () => DEC,
			fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
				const request = new Request(input, init);
				if (request.url.endsWith("/2/tweets")) {
					return new Response("{}", {
						status: 429,
						headers: { "retry-after": "120" },
					});
				}
				return fake.fetch(request);
			}) as typeof fetch,
		});
		await expect(
			xAdapter.publish(ctx, xPublishInput(), xCred()),
		).rejects.toMatchObject({ name: "RetryableError", retryAfterSeconds: 120 });
	});

	it("stops with the paused message and makes no X request at the limit", async () => {
		await KV.put(KEY, "25000");
		const t = run();
		const error = await t.publish().catch((e: unknown) => e);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toContain(
			"X posting is paused until January 1, 2027",
		);
		expect(t.fake.calls).toHaveLength(0);
	});

	it("says credits are used up when X answers 402 to the create", async () => {
		const t = run({ postStatus: 402 });
		await expect(t.publish()).rejects.toMatchObject({
			userMessage: "X posting is paused: this tool's X credits are used up.",
		});
	});

	it("makes no second create when publish runs again over saved step results", async () => {
		const t = run();
		await t.publish();
		const callsAfterFirst = t.fake.calls.length;
		const again = recordingCtx(
			{ fetch: t.fake.fetch, now: () => DEC },
			t.saved,
		);
		const result = await xAdapter.publish(again.ctx, t.input, xCred());
		expect(result.externalPostId).toBe(FAKE_POST_ID);
		expect(again.ran).toEqual([]);
		expect(t.fake.calls).toHaveLength(callsAfterFirst);
		expect(tweets(t.fake)).toHaveLength(1);
	});

	it("saves every step result as plain data", async () => {
		const t = run();
		await t.publish();
		for (const [name, text] of t.saved) {
			expect(JSON.parse(text), name).toBeTypeOf("object");
			expect(text).not.toContain("fake-access-token");
		}
	});
});

describe("the credential", () => {
	it("reads a fresh credential inside every step that sends a token and uses its token and username", async () => {
		const asked: number[] = [];
		const fresh = async () => {
			asked.push(asked.length);
			return xCred({
				secret: {
					...xCred().secret,
					accessToken: `fresh-${asked.length}`,
					username: "renamed",
				},
			});
		};
		const t = run({}, 10 * MIB, {
			freshCredential: fresh as never,
		});
		const result = await t.publish();
		const tokens = t.fake.calls.map((call) => call.authorization);
		expect(tokens.every((token) => token?.startsWith("Bearer fresh-"))).toBe(
			true,
		);
		expect(new Set(tokens).size).toBe(asked.length);
		expect(asked.length).toBe(t.ran.length);
		expect(result.url).toBe(`https://x.com/renamed/status/${FAKE_POST_ID}`);
	});
});

describe("error table", () => {
	const phases: Array<[string, (url: string, method: string) => boolean]> = [
		["initialize", (url) => url.endsWith("/initialize")],
		["append", (url) => url.endsWith("/append")],
		["finalize", (url) => url.endsWith("/finalize")],
		["processing", (url, method) => method === "GET" && url.includes("upload")],
		["post", (url) => url.endsWith("/2/tweets")],
	];

	for (const [phase, matches] of phases) {
		it(`maps a network error in "${phase}"`, async () => {
			const fake = createFakeX();
			const { ctx } = recordingCtx({
				now: () => DEC,
				fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
					const request = new Request(input, init);
					const url = request.url.split("?")[0] ?? "";
					if (matches(url, request.method)) throw new TypeError("network");
					return fake.fetch(request);
				}) as typeof fetch,
			});
			const error = await xAdapter
				.publish(ctx, xPublishInput(), xCred())
				.catch((e: unknown) => e);
			expect(error).toBeInstanceOf(
				phase === "post" ? UnknownOutcomeError : RetryableError,
			);
		});
	}
});
