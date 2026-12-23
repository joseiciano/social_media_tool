import { describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import { CHUNK_BYTES, chunkRange, planChunks } from "./chunks";
import { PROCESSING_TIMEOUT } from "./fail-reasons";
import {
	createFakeTikTok,
	FAKE_PUBLISH_ID,
	FAKE_TIKTOK_ACCOUNT_1,
	FAKE_UPLOAD_TOKEN,
	type FakeTikTok,
	type FakeTikTokOptions,
} from "./fake-tiktok";
import { publish } from "./publish";
import { statusChecksAllowed, statusWaitSeconds } from "./status";
import {
	fakeVideoSource,
	patternBytes,
	recordingCtx,
	sameBytes,
	tiktokCred,
	tiktokEnv,
	tiktokPublishInput,
} from "./test-support";

const MIB = 1024 * 1024;
const audited = { ...tiktokEnv, TIKTOK_AUDITED: "1" };
const SELF = { privacy: "SELF_ONLY" };

function setup(
	fakeOptions: FakeTikTokOptions = {},
	size = 10 * MIB,
	extra: {
		options?: unknown;
		env?: Env;
		fetch?: (fake: FakeTikTok) => typeof fetch;
		durationSeconds?: number;
		saved?: Map<string, string>;
	} = {},
) {
	const bytes = patternBytes(size);
	const fake = createFakeTikTok({
		otherTokens: FAKE_TIKTOK_ACCOUNT_1,
		...fakeOptions,
	});
	const recorded = recordingCtx(
		{
			fetch: extra.fetch ? extra.fetch(fake) : fake.fetch,
			env: extra.env ?? tiktokEnv,
		},
		extra.saved,
	);
	const input = tiktokPublishInput("key", {
		video: fakeVideoSource(bytes, {
			durationSeconds: extra.durationSeconds ?? 10,
		}),
		options: extra.options ?? SELF,
		caption: "my caption",
	});
	return {
		fake,
		bytes,
		input,
		...recorded,
		publish: () => publish(recorded.ctx, input, tiktokCred()),
	};
}

async function failureOf(call: Promise<unknown>): Promise<unknown> {
	try {
		await call;
	} catch (error) {
		return error;
	}
	return undefined;
}

const callsTo = (fake: FakeTikTok, path: string) =>
	fake.calls.filter((call) => call.url.includes(path));

describe("chunk plan", () => {
	it.each([
		[4_000_000, 1, 4_000_000],
		[CHUNK_BYTES, 1, CHUNK_BYTES],
		[CHUNK_BYTES + 1, 1, CHUNK_BYTES + 1],
		[40 * MIB, 2, CHUNK_BYTES],
		[4_000_000_000, 238, CHUNK_BYTES],
	])("a video of %i bytes has %i chunk(s) of %i", (size, total, chunkSize) => {
		expect(planChunks(size)).toEqual({ chunkSize, totalChunks: total });
	});

	it("gives the last chunk the rest, and the ranges cover the video once", () => {
		for (const size of [4_000_000, 40 * MIB, 4_000_000_000]) {
			const plan = planChunks(size);
			let next = 0;
			for (let n = 1; n <= plan.totalChunks; n++) {
				const { offset, length } = chunkRange(plan, size, n);
				expect(offset).toBe(next);
				next += length;
			}
			expect(next).toBe(size);
		}
		const plan = planChunks(40 * MIB);
		expect(chunkRange(plan, 40 * MIB, 2).length).toBe(24 * MIB);
		const big = planChunks(4_000_000_000);
		expect(chunkRange(big, 4_000_000_000, 238).length).toBe(
			4_000_000_000 - 237 * CHUNK_BYTES,
		);
	});

	it("waits 15, 30, 60, 120 seconds, then 5 minutes, up to an hour in all", () => {
		expect([1, 2, 3, 4, 5, 6].map(statusWaitSeconds)).toEqual([
			15, 30, 60, 120, 300, 300,
		]);
		const checks = statusChecksAllowed();
		let total = 0;
		for (let n = 1; n <= checks; n++) total += statusWaitSeconds(n);
		expect(total).toBeLessThanOrEqual(3600);
		expect(total + statusWaitSeconds(checks + 1)).toBeGreaterThan(3600);
	});
});

describe("the steps", () => {
	it("sends a 40 MiB video as 2 chunks and returns publish:<id>", async () => {
		const t = setup({}, 40 * MIB, {
			options: { ...SELF, allowComments: true },
		});
		const result = await t.publish();

		expect(result).toEqual({
			externalPostId: `publish:${FAKE_PUBLISH_ID}`,
			url: null,
		});
		expect(t.ran).toEqual([
			"creator",
			"init",
			"upload chunk 1",
			"upload chunk 2",
			"status 1",
		]);
		expect(t.sleeps).toEqual([{ name: "status wait 1", seconds: 15 }]);

		const [init] = callsTo(t.fake, "/video/init/");
		expect(init?.json).toEqual({
			post_info: {
				title: "my caption",
				privacy_level: "SELF_ONLY",
				disable_comment: false,
				disable_duet: true,
				disable_stitch: true,
				brand_content_toggle: false,
				brand_organic_toggle: false,
			},
			source_info: {
				source: "FILE_UPLOAD",
				video_size: 40 * MIB,
				chunk_size: CHUNK_BYTES,
				total_chunk_count: 2,
			},
		});

		const chunks = t.fake.calls.flatMap((call) =>
			call.chunk ? [call.chunk] : [],
		);
		expect(chunks.map((chunk) => chunk.contentRange)).toEqual([
			`bytes 0-${CHUNK_BYTES - 1}/${40 * MIB}`,
			`bytes ${CHUNK_BYTES}-${40 * MIB - 1}/${40 * MIB}`,
		]);
		expect(chunks.map((chunk) => chunk.contentLength)).toEqual([
			String(CHUNK_BYTES),
			String(24 * MIB),
		]);
		expect(chunks.every((chunk) => chunk.contentType === "video/mp4")).toBe(
			true,
		);
		expect(sameBytes(t.fake.uploaded(), t.bytes)).toBe(true);
	});

	it("sends one chunk of the whole size for a small video", async () => {
		const t = setup({}, 4_000_000);
		await t.publish();
		const [init] = callsTo(t.fake, "/video/init/");
		expect(init?.json).toMatchObject({
			source_info: {
				video_size: 4_000_000,
				chunk_size: 4_000_000,
				total_chunk_count: 1,
			},
		});
		expect(t.fake.uploaded().byteLength).toBe(4_000_000);
	});

	it("sends no token to the upload host", async () => {
		const t = setup({}, 1000);
		await t.publish();
		const upload = t.fake.calls.find((call) => call.chunk);
		expect(upload?.authorization).toBeNull();
	});

	it("waits 15, 30, 60, 120 and then 300 seconds while TikTok processes", async () => {
		const t = setup({
			publish: {
				statuses: [
					{ status: "PROCESSING_UPLOAD" },
					{ status: "PROCESSING_DOWNLOAD" },
					{ status: "SEND_TO_USER_INBOX" },
					{ status: "PROCESSING_UPLOAD" },
					{ status: "PROCESSING_UPLOAD" },
					{ status: "PUBLISH_COMPLETE" },
				],
			},
		});
		await t.publish();
		expect(t.sleeps.map((sleep) => sleep.seconds)).toEqual([
			15, 30, 60, 120, 300, 300,
		]);
		expect(t.sleeps.map((sleep) => sleep.name)).toEqual([
			"status wait 1",
			"status wait 2",
			"status wait 3",
			"status wait 4",
			"status wait 5",
			"status wait 6",
		]);
	});

	it("gives up after an hour of processing with TikTok's own advice", async () => {
		const t = setup({
			publish: { statuses: [{ status: "PROCESSING_UPLOAD" }] },
		});
		const error = await failureOf(t.publish());
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(PROCESSING_TIMEOUT);
		expect(PROCESSING_TIMEOUT).toBe(
			"TikTok did not finish processing this video within an hour. Check TikTok before you retry.",
		);
		const total = t.sleeps.reduce((sum, sleep) => sum + sleep.seconds, 0);
		expect(total).toBeLessThanOrEqual(3600);
		expect(t.sleeps).toHaveLength(statusChecksAllowed());
	});

	it("does not know a status it was never told about", async () => {
		const t = setup({ publish: { statuses: [{ status: "MYSTERY" }] } });
		expect(await failureOf(t.publish())).toBeInstanceOf(PermanentError);
	});
});

describe("fail_reason", () => {
	const permanent: Array<[string, string]> = [
		["file_format_check_failed", "could not read this video file"],
		["duration_check_failed", "length of this video"],
		["frame_rate_check_failed", "frame rate"],
		["picture_size_check_failed", "picture size"],
		["publish_cancelled", "cancelled"],
		["spam_risk_too_many_posts", "daily post limit"],
		["spam_risk_user_banned_from_posting", "restricted posting"],
		["spam_risk_text", "caption"],
		["spam_risk", "spam"],
		["spam_risk_something_new", "spam risk"],
		[
			"internal",
			"TikTok had an internal error. Check TikTok before you retry.",
		],
		["something_new", "did not publish this video"],
	];
	it.each(permanent)(
		"%s is a PermanentError with its own sentence",
		async (reason, part) => {
			const t = setup({
				publish: { statuses: [{ status: "FAILED", fail_reason: reason }] },
			});
			const error = await failureOf(t.publish());
			expect(error).toBeInstanceOf(PermanentError);
			expect((error as PermanentError).userMessage).toContain(part);
		},
	);

	it("keeps every known sentence different", async () => {
		const sentences = new Set<string>();
		for (const [reason] of permanent.slice(0, 11)) {
			const t = setup({
				publish: { statuses: [{ status: "FAILED", fail_reason: reason }] },
			});
			sentences.add(
				((await failureOf(t.publish())) as PermanentError).userMessage,
			);
		}
		expect(sentences.size).toBe(11);
	});

	it("logs a reason it does not know", async () => {
		const t = setup({
			publish: {
				statuses: [{ status: "FAILED", fail_reason: "something_new" }],
			},
		});
		await failureOf(t.publish());
		expect(t.logs).toContainEqual({
			event: "tiktok_fail_reason_unknown",
			fields: { reason: "something_new" },
		});
	});

	it("auth_removed asks the user to reconnect", async () => {
		const t = setup({
			publish: {
				statuses: [{ status: "FAILED", fail_reason: "auth_removed" }],
			},
		});
		expect(await failureOf(t.publish())).toBeInstanceOf(ReconnectNeededError);
	});
});

describe("the creator step", () => {
	it("refuses a privacy TikTok no longer offers, with no init", async () => {
		const t = setup(
			{ creatorInfo: { privacy_level_options: ["SELF_ONLY"] } },
			1000,
			{ env: audited, options: { privacy: "PUBLIC_TO_EVERYONE" } },
		);
		const error = await failureOf(t.publish());
		expect((error as PermanentError).userMessage).toBe(
			"TikTok no longer offers Everyone for this account. Pick another visibility and schedule again.",
		);
		expect(callsTo(t.fake, "/video/init/")).toHaveLength(0);
	});

	it("refuses a video longer than the creator's maximum", async () => {
		const t = setup(
			{ creatorInfo: { max_video_post_duration_sec: 90 } },
			1000,
			{
				durationSeconds: 91,
			},
		);
		const error = await failureOf(t.publish());
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(
			"This video is longer than your TikTok account allows (max 1:30).",
		);
	});

	it("accepts a video exactly as long as the maximum", async () => {
		const t = setup(
			{ creatorInfo: { max_video_post_duration_sec: 90 } },
			1000,
			{
				durationSeconds: 90,
			},
		);
		await expect(t.publish()).resolves.toBeDefined();
	});

	it("refuses any privacy but SELF_ONLY while the app is not audited, with no TikTok call", async () => {
		const t = setup({}, 1000, { options: { privacy: "PUBLIC_TO_EVERYONE" } });
		const error = await failureOf(t.publish());
		expect(error).toBeInstanceOf(PermanentError);
		expect(t.fake.calls).toHaveLength(0);
	});

	it("allows a public post when the app is audited", async () => {
		const t = setup({}, 1000, {
			env: audited,
			options: { privacy: "PUBLIC_TO_EVERYONE" },
		});
		await t.publish();
		const [init] = callsTo(t.fake, "/video/init/");
		expect(init?.json).toMatchObject({
			post_info: { privacy_level: "PUBLIC_TO_EVERYONE" },
		});
	});

	it("sends off an interaction the creator turned off, and logs it", async () => {
		const t = setup(
			{ creatorInfo: { duet_disabled: true, comment_disabled: true } },
			1000,
			{
				options: {
					...SELF,
					allowComments: true,
					allowDuet: true,
					allowStitch: true,
				},
			},
		);
		await t.publish();
		const [init] = callsTo(t.fake, "/video/init/");
		expect(init?.json).toMatchObject({
			post_info: {
				disable_comment: true,
				disable_duet: true,
				disable_stitch: false,
			},
		});
		expect(t.logs).toEqual([
			{
				event: "tiktok_interaction_forced_off",
				fields: { interaction: "comment" },
			},
			{
				event: "tiktok_interaction_forced_off",
				fields: { interaction: "duet" },
			},
		]);
	});

	it("sends the commercial content flags only with commercial content on", async () => {
		const t = setup({}, 1000, {
			env: audited,
			options: {
				privacy: "PUBLIC_TO_EVERYONE",
				commercialContent: true,
				ownBrand: true,
				brandedContent: true,
			},
		});
		await t.publish();
		expect(callsTo(t.fake, "/video/init/")[0]?.json).toMatchObject({
			post_info: { brand_content_toggle: true, brand_organic_toggle: true },
		});
		const off = setup({}, 1000, {
			env: audited,
			options: {
				privacy: "PUBLIC_TO_EVERYONE",
				ownBrand: true,
				brandedContent: true,
			},
		});
		await off.publish();
		expect(callsTo(off.fake, "/video/init/")[0]?.json).toMatchObject({
			post_info: { brand_content_toggle: false, brand_organic_toggle: false },
		});
	});

	it("refuses options that do not parse", async () => {
		const t = setup({}, 1000, { options: { privacy: "EVERYONE" } });
		expect(await failureOf(t.publish())).toBeInstanceOf(PermanentError);
		expect(t.fake.calls).toHaveLength(0);
	});

	it.each([
		["spam_risk_user_banned_from_posting", "restricted posting"],
		["spam_risk_too_many_posts", "daily post limit"],
		["something_else", "does not allow this account to post"],
	])(
		"a creator who cannot post (%s) is a PermanentError",
		async (code, part) => {
			const t = setup({ creatorInfoFailure: { status: 403, code } });
			const error = await failureOf(t.publish());
			expect(error).toBeInstanceOf(PermanentError);
			expect((error as PermanentError).userMessage).toContain(part);
		},
	);

	it("waits until midnight UTC when the app's daily user cap is reached, and logs it", async () => {
		const t = setup(
			{ creatorInfoFailure: { status: 403, code: "reached_active_user_cap" } },
			1000,
			{},
		);
		t.ctx.now = () => new Date("2026-12-10T22:30:00Z");
		const error = await failureOf(t.publish());
		expect(error).toBeInstanceOf(RetryableError);
		expect((error as RetryableError).retryAfterSeconds).toBe(5400);
		expect(t.logs.map((log) => log.event)).toEqual(["tiktok_active_user_cap"]);
		expect(callsTo(t.fake, "/video/init/")).toHaveLength(0);
	});
});

describe("the init step", () => {
	it("a timeout is UnknownOutcomeError after exactly one init request", async () => {
		const t = setup({ publish: { initNetworkError: true } });
		const error = await failureOf(t.publish());
		expect(error).toBeInstanceOf(UnknownOutcomeError);
		expect(callsTo(t.fake, "/video/init/")).toHaveLength(1);
		expect(t.ran).toEqual(["creator", "init"]);
	});

	it("a failed credential read is retryable, not an unknown outcome", async () => {
		const t = setup({}, 1000);
		let calls = 0;
		t.ctx.freshCredential = async <T>() => {
			calls += 1;
			if (calls === 2) throw new Error("database down");
			return tiktokCred() as unknown as import("../../contract/types").Cred<T>;
		};
		expect(await failureOf(t.publish())).toBeInstanceOf(RetryableError);
		expect(callsTo(t.fake, "/video/init/")).toHaveLength(0);
	});

	it("a 5xx is UnknownOutcomeError", async () => {
		const t = setup({ publish: { initFailure: { status: 503 } } });
		expect(await failureOf(t.publish())).toBeInstanceOf(UnknownOutcomeError);
	});

	it("an answer without a publish id is UnknownOutcomeError", async () => {
		const t = setup({}, 1000, {
			fetch: (fake) =>
				(async (input: RequestInfo | URL, init?: RequestInit) => {
					const request = new Request(input, init);
					if (request.url.includes("/video/init/")) {
						return Response.json({ data: {}, error: { code: "ok" } });
					}
					return fake.fetch(request);
				}) as typeof fetch,
		});
		expect(await failureOf(t.publish())).toBeInstanceOf(UnknownOutcomeError);
	});
});

describe("the chunk steps", () => {
	it("a 503 on a chunk is a RetryableError and the replay sends the same range again", async () => {
		const t = setup({ publish: { chunkStatuses: { 2: [503] } } }, 40 * MIB);
		const first = await failureOf(t.publish());
		expect(first).toBeInstanceOf(RetryableError);
		expect(t.ran).toEqual([
			"creator",
			"init",
			"upload chunk 1",
			"upload chunk 2",
		]);

		const again = recordingCtx(
			{ fetch: t.fake.fetch, env: tiktokEnv },
			t.saved,
		);
		const result = await publish(again.ctx, t.input, tiktokCred());
		expect(again.ran).toEqual(["upload chunk 2", "status 1"]);
		expect(result.externalPostId).toBe(`publish:${FAKE_PUBLISH_ID}`);

		const ranges = t.fake.calls.flatMap((call) =>
			call.chunk ? [call.chunk.contentRange] : [],
		);
		expect(ranges).toEqual([
			`bytes 0-${CHUNK_BYTES - 1}/${40 * MIB}`,
			`bytes ${CHUNK_BYTES}-${40 * MIB - 1}/${40 * MIB}`,
			`bytes ${CHUNK_BYTES}-${40 * MIB - 1}/${40 * MIB}`,
		]);
		expect(sameBytes(t.fake.uploaded(), t.bytes)).toBe(true);
		expect(t.fake.initCount()).toBe(1);
	});

	it("a refused chunk (4xx) is a PermanentError that does not show the URL", async () => {
		const t = setup({ publish: { chunkStatuses: { 1: [403] } } }, 1000);
		const error = (await failureOf(t.publish())) as PermanentError;
		expect(error).toBeInstanceOf(PermanentError);
		expect(error.userMessage).toBe("TikTok did not accept the upload.");
	});

	it("refuses a redirect from the upload host", async () => {
		const t = setup({ publish: { chunkStatuses: { 1: [302] } } }, 1000);
		expect(await failureOf(t.publish())).toBeInstanceOf(PermanentError);
	});

	it.each([
		["http", "http://open-upload.tiktokapis.com/video/?upload_id=1"],
		["another host", "https://evil.example/video/?upload_id=1"],
		["a look-alike host", "https://open-upload.tiktokapis.com.evil.example/v"],
		["the API host", "https://open.tiktokapis.com/video/?upload_id=1"],
		["user info", "https://user:pw@open-upload.tiktokapis.com/video/"],
		["a port", "https://open-upload.tiktokapis.com:8443/video/"],
		["no URL", "not a url"],
	])(
		"refuses an upload URL with %s before any byte is sent",
		async (_name, uploadUrl) => {
			const t = setup({ publish: { uploadUrl } }, 1000);
			const error = (await failureOf(t.publish())) as PermanentError;
			expect(error).toBeInstanceOf(PermanentError);
			expect(t.fake.calls.some((call) => call.chunk)).toBe(false);
			expect(t.fake.calls.some((call) => call.method === "PUT")).toBe(false);
			expect(error.message).not.toContain(uploadUrl);
			expect(error.userMessage).not.toContain("evil");
		},
	);

	it("never logs or shows the upload URL or its token", async () => {
		const t = setup({ publish: { chunkStatuses: { 1: [503] } } }, 1000);
		const error = (await failureOf(t.publish())) as Error;
		await publish(
			recordingCtx({ fetch: t.fake.fetch, env: tiktokEnv }, t.saved).ctx,
			t.input,
			tiktokCred(),
		);
		expect(`${error.message}${JSON.stringify(t.logs)}`).not.toContain(
			FAKE_UPLOAD_TOKEN,
		);
	});

	it("a failure in the middle of the video stream passes through", async () => {
		const t = setup({}, 1000);
		t.input.video.read = async () =>
			new ReadableStream({
				start(controller) {
					controller.enqueue(new Uint8Array(10));
					controller.error(
						new PermanentError({ message: "gone", userMessage: "Video gone." }),
					);
				},
			});
		const error = (await failureOf(t.publish())) as PermanentError;
		expect(error).toBeInstanceOf(PermanentError);
		expect(error.userMessage).toBe("Video gone.");
	});

	it("a read failure of the video passes through", async () => {
		const t = setup({}, 1000);
		t.input.video.read = async () => {
			throw new PermanentError({ message: "gone", userMessage: "Video gone." });
		};
		const error = (await failureOf(t.publish())) as PermanentError;
		expect(error.userMessage).toBe("Video gone.");
	});
});

describe("replay and errors per step", () => {
	it("every step result survives a JSON round trip and a replay makes no second init", async () => {
		const t = setup({}, 20 * MIB);
		await t.publish();
		for (const [name, json] of t.saved) {
			expect(JSON.parse(json), name).toEqual(
				JSON.parse(JSON.stringify(JSON.parse(json))),
			);
		}
		const initsBefore = t.fake.initCount();
		const again = recordingCtx(
			{ fetch: t.fake.fetch, env: tiktokEnv },
			t.saved,
		);
		const result = await publish(again.ctx, t.input, tiktokCred());
		expect(again.ran).toEqual([]);
		expect(t.fake.initCount()).toBe(initsBefore);
		expect(result.externalPostId).toBe(`publish:${FAKE_PUBLISH_ID}`);
	});

	it("keeps the upload URL out of nothing but the init result", async () => {
		const t = setup({}, 1000);
		await t.publish();
		const holders = [...t.saved].filter(([, json]) =>
			json.includes(FAKE_UPLOAD_TOKEN),
		);
		expect(holders.map(([name]) => name)).toEqual(["init"]);
	});

	const networkDown = (path: string) => (fake: FakeTikTok) =>
		(async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			if (request.url.includes(path)) throw new TypeError("network down");
			return fake.fetch(request);
		}) as typeof fetch;

	it.each([
		["creator", "creator_info", RetryableError],
		["init", "/video/init/", UnknownOutcomeError],
		["upload chunk 1", "open-upload", RetryableError],
		["status 1", "/status/fetch/", RetryableError],
	])("a network error in %s maps per step", async (_step, path, expected) => {
		const t = setup({}, 1000, { fetch: networkDown(path) });
		expect(await failureOf(t.publish())).toBeInstanceOf(expected);
	});

	it.each([
		[
			"creator",
			{ creatorInfoFailure: { status: 401, code: "access_token_invalid" } },
		],
		[
			"status 1",
			{
				publish: {
					statusFailure: { status: 401, code: "access_token_invalid" },
				},
			},
		],
	] as Array<[string, FakeTikTokOptions]>)(
		"a rejected token in %s needs a reconnect",
		async (_step, fakeOptions) => {
			const t = setup(fakeOptions);
			expect(await failureOf(t.publish())).toBeInstanceOf(ReconnectNeededError);
		},
	);

	it("a 503 from the status call is retryable", async () => {
		const t = setup({ publish: { statusFailure: { status: 503 } } });
		expect(await failureOf(t.publish())).toBeInstanceOf(RetryableError);
	});

	it("asks for a fresh credential inside each step that sends a token, and not for a chunk", async () => {
		let asked = 0;
		const t = setup({}, 1000);
		const stepOf: string[] = [];
		const base = t.ctx.step;
		t.ctx.step = (name, fn) => {
			stepOf.push(name);
			return base(name, fn);
		};
		t.ctx.freshCredential = async <T>() => {
			asked += 1;
			const cred = tiktokCred();
			stepOf.push(`fresh ${asked}`);
			return {
				...cred,
				secret: { ...cred.secret, accessToken: `fresh-token-${asked}` },
			} as unknown as import("../../contract/types").Cred<T>;
		};
		await publish(t.ctx, t.input, tiktokCred());
		expect(asked).toBe(3);
		expect(t.fake.calls.map((call) => call.authorization)).toEqual([
			"Bearer fresh-token-1",
			"Bearer fresh-token-2",
			null,
			"Bearer fresh-token-3",
		]);
	});

	it("refuses a video without bytes", async () => {
		const t = setup({}, 1000);
		t.input.video = fakeVideoSource(new Uint8Array(0));
		expect(await failureOf(t.publish())).toBeInstanceOf(PermanentError);
	});
});

describe("public post id and url", () => {
	it("returns the first id exactly and the post url", async () => {
		const t = setup({
			publish: {
				publicIdsRaw: "[7123456789012345678, 7123456789012345679]",
			},
		});
		const result = await t.publish();
		expect(result.externalPostId).toBe("7123456789012345678");
		expect(result.url).toBe(
			`https://www.tiktok.com/@${tiktokCred().secret.username}/video/7123456789012345678`,
		);
	});

	it.each(["[]", "null"])("falls back to publish:<id> for %s", async (raw) => {
		const t = setup({ publish: { publicIdsRaw: raw } });
		expect(await t.publish()).toEqual({
			externalPostId: `publish:${FAKE_PUBLISH_ID}`,
			url: null,
		});
	});

	it("gives the id but no url when the saved name is not a handle", async () => {
		const t = setup({ publish: { publicIdsRaw: "[7123456789012345678]" } });
		const cred = tiktokCred();
		cred.secret.username = "My Name \u{1F600}";
		const result = await publish(t.ctx, t.input, cred);
		expect(result).toEqual({
			externalPostId: "7123456789012345678",
			url: null,
		});
	});

	it("ignores an id that is not digits", async () => {
		const t = setup({ publish: { publicIdsRaw: '["../evil"]' } });
		expect((await t.publish()).url).toBeNull();
	});
});

describe("init and status errors", () => {
	const where = [
		[
			"init",
			(status: number, code: string) => ({ initFailure: { status, code } }),
		],
		[
			"status",
			(status: number, code: string) => ({ statusFailure: { status, code } }),
		],
	] as const;

	describe.each(where)("%s", (_name, failure) => {
		it("asks for a private account", async () => {
			const t = setup({
				publish: failure(
					403,
					"unaudited_client_can_only_post_to_private_accounts",
				),
			});
			const error = await failureOf(t.publish());
			expect(error).toBeInstanceOf(PermanentError);
			expect((error as PermanentError).userMessage).toBe(
				"Set your TikTok account to private, then retry. TikTok allows only private accounts until it approves this app.",
			);
		});

		it("says the daily post limit is reached", async () => {
			const t = setup({ publish: failure(403, "spam_risk_too_many_posts") });
			const error = await failureOf(t.publish());
			expect(error).toBeInstanceOf(PermanentError);
			expect((error as PermanentError).userMessage).toBe(
				"TikTok's daily post limit for this account is reached. Try again tomorrow.",
			);
		});

		it.each([
			["23:00", "2026-12-10T23:00:00Z", 3600],
			["00:00", "2026-12-11T00:00:00Z", 86400],
		])(
			"waits until midnight UTC at %s and logs it",
			async (_at, now, seconds) => {
				const t = setup({ publish: failure(403, "reached_active_user_cap") });
				t.ctx.now = () => new Date(now);
				const error = await failureOf(t.publish());
				expect(error).toBeInstanceOf(RetryableError);
				expect((error as RetryableError).retryAfterSeconds).toBe(seconds);
				expect(t.logs.map((log) => log.event)).toContain(
					"tiktok_active_user_cap",
				);
				expect(JSON.stringify(t.logs)).not.toContain("upload");
			},
		);

		it("a 429 keeps the Retry-After seconds", async () => {
			const t = setup(
				{
					publish: failure(429, "rate_limit_exceeded"),
				},
				10 * MIB,
				{
					fetch: (fake) => async (input, init) => {
						const response = await fake.fetch(input, init);
						return response.status === 429
							? new Response(response.body, {
									status: 429,
									headers: { "retry-after": "120" },
								})
							: response;
					},
				},
			);
			const error = await failureOf(t.publish());
			expect((error as RetryableError).retryAfterSeconds).toBe(120);
		});

		it("a 429 is retryable with 60 seconds", async () => {
			const t = setup({ publish: failure(429, "rate_limit_exceeded") });
			const error = await failureOf(t.publish());
			expect(error).toBeInstanceOf(RetryableError);
			expect((error as RetryableError).retryAfterSeconds).toBe(60);
		});
	});
});
