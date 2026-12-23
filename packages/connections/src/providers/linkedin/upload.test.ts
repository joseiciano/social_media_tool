import { describe, expect, it } from "vitest";
import type { PublishCtx } from "../../contract/types";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import {
	createFakeLinkedin,
	FAKE_UPLOAD_TOKEN,
	FAKE_VIDEO_URN,
	type FakeLinkedin,
	type FakeLinkedinOptions,
} from "./fake-linkedin";
import { publish } from "./publish";
import {
	LINKEDIN_MEMBER_ID,
	linkedinCred,
	linkedinCtx,
	linkedinPublishInput,
	patternChecksum,
	streamedVideoSource,
} from "./test-support";
import { LINKEDIN_VERSION } from "./version";

const MIB = 1024 * 1024;
const NOW = new Date("2026-12-10T18:00:00.000Z");
const MIDNIGHT_SECONDS = 6 * 3600;

type Harness = {
	fake: FakeLinkedin;
	steps: string[];
	sleeps: [string, number][];
	logs: string[];
	ctx: PublishCtx;
};

function harness(
	options: FakeLinkedinOptions = {},
	overrides: Partial<PublishCtx> = {},
	retries = 0,
): Harness {
	const fake = createFakeLinkedin({
		otherTokens: { sub: LINKEDIN_MEMBER_ID, name: "Fake Member" },
		...options,
	});
	const steps: string[] = [];
	const sleeps: [string, number][] = [];
	const logs: string[] = [];
	const ctx = linkedinCtx({
		fetch: fake.fetch,
		now: () => NOW,
		log: (...args: unknown[]) => {
			logs.push(JSON.stringify(args));
		},
		step: async (name, fn) => {
			steps.push(name);
			for (let attempt = 0; ; attempt++) {
				try {
					return structuredClone(await fn());
				} catch (error) {
					if (!(error instanceof RetryableError) || attempt >= retries) {
						throw error;
					}
				}
			}
		},
		sleep: async (name, seconds) => {
			sleeps.push([name, seconds]);
		},
		...overrides,
	});
	return { fake, steps, sleeps, logs, ctx };
}

async function failureOf(call: Promise<unknown>): Promise<unknown> {
	try {
		await call;
	} catch (error) {
		return error;
	}
	return undefined;
}

const NOT_READY = "LinkedIn posting is not ready yet.";

function run(h: Harness, size: number, extra = {}) {
	return failureOf(
		publish(
			h.ctx,
			linkedinPublishInput("key", {
				video: streamedVideoSource(size),
				...extra,
			}),
			linkedinCred(),
		),
	);
}

describe("upload steps", () => {
	it("sends 5 instructed parts of a 20 MiB video in one step and ends at the post stub", async () => {
		const h = harness();
		const error = await run(h, 20 * MIB);

		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(NOT_READY);
		expect(h.steps).toEqual(["init", "upload parts 1", "finalize", "status 1"]);
		expect(h.fake.uploads.map((u) => u.part)).toEqual([1, 2, 3, 4, 5]);
		expect(h.fake.uploads.map((u) => u.contentLength)).toEqual(
			Array(5).fill(String(4 * MIB)),
		);
		expect(h.fake.uploads.reduce((sum, u) => sum + u.checksum, 0)).toBe(
			patternChecksum(20 * MIB),
		);
		expect(h.fake.finalizations).toEqual([
			{
				finalizeUploadRequest: {
					video: FAKE_VIDEO_URN,
					uploadToken: FAKE_UPLOAD_TOKEN,
					uploadedPartIds: [1, 2, 3, 4, 5].map((n) => `"fake-etag-${n}"`),
				},
			},
		]);
	});

	it("takes two steps for 10 parts of a 40 MiB video (8 then 2)", async () => {
		const h = harness();
		await run(h, 40 * MIB);

		expect(h.steps).toEqual([
			"init",
			"upload parts 1",
			"upload parts 2",
			"finalize",
			"status 1",
		]);
		expect(h.fake.uploads).toHaveLength(10);
	});

	it("takes 16 steps for 125 parts and sends the ETags to finalize in order", async () => {
		const h = harness({ video: { partBytes: 1000 } });
		await run(h, 125_000);

		expect(h.steps.filter((s) => s.startsWith("upload parts"))).toHaveLength(
			16,
		);
		expect(h.fake.uploads).toHaveLength(125);
		const finalize = h.fake.finalizations[0] as {
			finalizeUploadRequest: { uploadedPartIds: string[] };
		};
		expect(finalize.finalizeUploadRequest.uploadedPartIds).toEqual(
			Array.from({ length: 125 }, (_, i) => `"fake-etag-${i + 1}"`),
		);
	});

	it("initializes with the owner URN and size, and asks for no captions or thumbnail", async () => {
		const h = harness();
		await run(h, 5 * MIB);

		const init = h.fake.calls.find((call) =>
			call.url.includes("initializeUpload"),
		);
		expect(init?.json).toEqual({
			initializeUploadRequest: {
				owner: `urn:li:person:${LINKEDIN_MEMBER_ID}`,
				fileSizeBytes: 5 * MIB,
				uploadCaptions: false,
				uploadThumbnail: false,
			},
		});
	});

	it("sends both version headers on every /rest/ call and no token to an upload URL", async () => {
		const h = harness();
		await run(h, 5 * MIB);

		const rest = h.fake.calls.filter((call) => call.url.includes("/rest/"));
		expect(rest).toHaveLength(3);
		for (const call of rest) {
			expect(call.headers.get("linkedin-version")).toBe(LINKEDIN_VERSION);
			expect(call.headers.get("x-restli-protocol-version")).toBe("2.0.0");
			expect(call.authorization).toBe("Bearer fake-access-token");
			expect(call.redirect).toBe("manual");
		}
		expect(h.fake.uploads.every((u) => u.authorization === null)).toBe(true);
	});

	it("sends a failed part again: the step repeats and finalize still gets the ETags in order", async () => {
		const h = harness(
			{
				video: {
					part: (part, attempt) =>
						part === 3 && attempt === 1
							? new Response(null, { status: 503 })
							: undefined,
				},
			},
			{},
			1,
		);
		const error = await run(h, 20 * MIB);

		expect((error as PermanentError).userMessage).toBe(NOT_READY);
		expect(h.steps.filter((s) => s === "upload parts 1")).toHaveLength(1);
		expect(h.fake.uploads.map((u) => u.part)).toEqual([1, 2, 1, 2, 3, 4, 5]);
		const finalize = h.fake.finalizations[0] as {
			finalizeUploadRequest: { uploadedPartIds: string[] };
		};
		expect(finalize.finalizeUploadRequest.uploadedPartIds).toEqual(
			[1, 2, 3, 4, 5].map((n) => `"fake-etag-${n}"`),
		);
	});

	it("uses a fresh token inside each step that sends one", async () => {
		let issued = 0;
		const h = harness(
			{},
			{
				freshCredential: (async () => {
					issued += 1;
					return linkedinCred({
						secret: { accessToken: `fresh-token-${issued}` },
					});
				}) as PublishCtx["freshCredential"],
			},
		);
		await run(h, 5 * MIB);

		const rest = h.fake.calls.filter((call) => call.url.includes("/rest/"));
		expect(rest.map((call) => call.authorization)).toEqual([
			"Bearer fresh-token-1",
			"Bearer fresh-token-2",
			"Bearer fresh-token-3",
		]);
	});

	it("rejects a video with no bytes before any call", async () => {
		const h = harness();
		const error = await run(h, 5 * MIB, {
			video: streamedVideoSource(0),
		});
		expect(error).toBeInstanceOf(PermanentError);
		expect(h.fake.calls).toHaveLength(0);
	});

	it("passes a PermanentError from video.read through", async () => {
		const h = harness();
		const gone = new PermanentError({
			message: "gone",
			userMessage: "The video is no longer in the library.",
		});
		const video = streamedVideoSource(5 * MIB, {
			read: async () => {
				throw gone;
			},
		});
		const error = await run(h, 5 * MIB, { video });
		expect(error).toBe(gone);
	});
});

describe("status polling", () => {
	it("waits 15 s and 30 s while LinkedIn answers PROCESSING twice, then moves on", async () => {
		const h = harness({
			video: { statuses: ["PROCESSING", "PROCESSING", "AVAILABLE"] },
		});
		const error = await run(h, 5 * MIB);

		expect(h.sleeps).toEqual([
			["status wait 1", 15],
			["status wait 2", 30],
		]);
		expect(h.steps.filter((s) => s.startsWith("status"))).toEqual([
			"status 1",
			"status 2",
			"status 3",
		]);
		expect((error as PermanentError).userMessage).toBe(NOT_READY);
	});

	it("sleeps 15, 30, 60, then 120 s, and gives a RetryableError after 30 minutes", async () => {
		const h = harness({ video: { statuses: ["PROCESSING"] } });
		const error = await run(h, 5 * MIB);

		expect(error).toBeInstanceOf(RetryableError);
		const seconds = h.sleeps.map(([, s]) => s);
		expect(seconds.slice(0, 5)).toEqual([15, 30, 60, 120, 120]);
		expect(seconds).toHaveLength(17);
		expect(seconds.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1800);
		expect(h.fake.statusCalls()).toBe(18);
	});

	it.each([
		["UNSUPPORTED_FORMAT", "LinkedIn does not support this video format."],
		["SOMETHING_NEW", "LinkedIn could not process this video."],
		[undefined, "LinkedIn could not process this video."],
	])(
		"PROCESSING_FAILED with reason %s ends as a PermanentError sentence",
		async (reason, sentence) => {
			const h = harness({
				video: {
					statuses: ["PROCESSING_FAILED"],
					...(reason ? { failureReason: reason } : {}),
				},
			});
			const error = await run(h, 5 * MIB);

			expect(error).toBeInstanceOf(PermanentError);
			expect((error as PermanentError).userMessage).toBe(sentence);
			expect(h.sleeps).toEqual([]);
		},
	);

	it("requests the video by its encoded URN", async () => {
		const h = harness();
		await run(h, 5 * MIB);
		const status = h.fake.calls.find((call) => call.method === "GET");
		expect(status?.url).toBe(
			`https://api.linkedin.com/rest/videos/${encodeURIComponent(FAKE_VIDEO_URN)}`,
		);
	});
});

describe("upload URL checks", () => {
	it.each([
		["http", "http://www.linkedin.com/dms-uploads/fake-video-01/1"],
		["another host", "https://evil.example/dms-uploads/fake-video-01/1"],
		["a look-alike host", "https://www.linkedin.com.evil.example/x/1"],
		[
			"user info",
			"https://user:pw@www.linkedin.com/dms-uploads/fake-video-01/1",
		],
		[
			"the sign-in path on www.linkedin.com",
			"https://www.linkedin.com/oauth/v2/x",
		],
		["a port", "https://www.linkedin.com:8443/dms-uploads/fake-video-01/1"],
		["no URL at all", "not a url"],
	])("refuses %s before any byte is sent", async (_name, url) => {
		const h = harness({ video: { uploadUrl: () => url } });
		const error = await run(h, 5 * MIB);

		expect(error).toBeInstanceOf(PermanentError);
		expect(h.steps).toEqual(["init"]);
		expect(h.fake.uploads).toEqual([]);
		expect(h.fake.calls.every((call) => call.method !== "PUT")).toBe(true);
		expect((error as PermanentError).message).not.toContain("evil");
		expect((error as PermanentError).userMessage).not.toContain("evil");
	});

	it("refuses a redirect from an upload URL and never follows it", async () => {
		const h = harness({
			video: {
				part: () =>
					new Response(null, {
						status: 302,
						headers: { location: "https://evil.example/" },
					}),
			},
		});
		const error = await run(h, 5 * MIB);

		expect(error).toBeInstanceOf(PermanentError);
		expect(h.fake.calls.filter((call) => call.method === "PUT")).toHaveLength(
			1,
		);
		expect(
			h.fake.calls.filter((call) => call.url.includes("evil")),
		).toHaveLength(0);
	});

	it("refuses an instruction plan with a gap", async () => {
		const h = harness({
			video: { partBytes: 2 * MIB },
		});
		const original = h.fake.fetch;
		h.ctx.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const isInit = (
				input instanceof Request ? input.url : String(input)
			).includes("initializeUpload");
			const response = await original(input, init);
			if (!isInit) return response;
			const body = (await response.json()) as {
				value: { uploadInstructions: { firstByte: number }[] };
			};
			const second = body.value.uploadInstructions[1];
			if (second) second.firstByte += 1;
			return Response.json(body);
		}) as typeof fetch;
		const error = await run(h, 5 * MIB);
		expect(error).toBeInstanceOf(PermanentError);
		expect(h.fake.uploads).toEqual([]);
	});
});

describe("per-step errors", () => {
	const message = (error: unknown) =>
		`${(error as Error).message} ${(error as PermanentError).userMessage ?? ""}`;

	function expectClean(error: unknown, h: Harness) {
		const text = message(error) + h.logs.join(" ");
		expect(text).not.toContain("fake-access-token");
		expect(text).not.toContain("dms-uploads");
		expect(text).not.toContain("secret-signature");
		expect(text).not.toContain(FAKE_UPLOAD_TOKEN);
	}

	const cases: [
		string,
		FakeLinkedinOptions["video"] extends infer V
			? (status: Response | Error) => V
			: never,
	][] = [
		["init", (failure) => ({ init: () => failure })],
		["finalize", (failure) => ({ finalize: () => failure })],
		["status", (failure) => ({ status: () => failure })],
	];

	for (const [step, option] of cases) {
		describe(step, () => {
			it("401 needs a reconnect", async () => {
				const h = harness({
					video: option(new Response(null, { status: 401 })),
				});
				const error = await run(h, 5 * MIB);
				expect(error).toBeInstanceOf(ReconnectNeededError);
				expectClean(error, h);
			});

			it("429 waits until midnight UTC", async () => {
				const h = harness({
					video: option(new Response(null, { status: 429 })),
				});
				const error = await run(h, 5 * MIB);
				expect(error).toBeInstanceOf(RetryableError);
				expect((error as RetryableError).retryAfterSeconds).toBe(
					MIDNIGHT_SECONDS,
				);
				expectClean(error, h);
			});

			it("5xx and a network failure are retryable", async () => {
				for (const failure of [
					new Response(null, { status: 502 }),
					new TypeError("network down"),
				]) {
					const h = harness({ video: option(failure) });
					const error = await run(h, 5 * MIB);
					expect(error).toBeInstanceOf(RetryableError);
					expectClean(error, h);
				}
			});

			it("400 is a PermanentError with a sentence", async () => {
				const h = harness({
					video: option(new Response("bad", { status: 400 })),
				});
				const error = await run(h, 5 * MIB);
				expect(error).toBeInstanceOf(PermanentError);
				expect((error as PermanentError).userMessage).toMatch(/\.$/);
				expectClean(error, h);
			});
		});
	}

	describe("upload parts", () => {
		it("429 and 5xx and a network failure are retryable", async () => {
			for (const failure of [
				new Response(null, { status: 429 }),
				new Response(null, { status: 500 }),
				new TypeError("network down"),
			]) {
				const h = harness({ video: { part: () => failure } });
				const error = await run(h, 5 * MIB);
				expect(error).toBeInstanceOf(RetryableError);
				expectClean(error, h);
			}
		});

		it("429 waits until midnight UTC", async () => {
			const h = harness({
				video: { part: () => new Response(null, { status: 429 }) },
			});
			const error = await run(h, 5 * MIB);
			expect((error as RetryableError).retryAfterSeconds).toBe(
				MIDNIGHT_SECONDS,
			);
		});

		it("a 400 and a 403 are permanent, and a missing ETag is retryable", async () => {
			for (const status of [400, 403]) {
				const h = harness({
					video: { part: () => new Response(null, { status }) },
				});
				const error = await run(h, 5 * MIB);
				expect(error).toBeInstanceOf(PermanentError);
				expectClean(error, h);
			}
			const h = harness({ video: { noEtag: true } });
			expect(await run(h, 5 * MIB)).toBeInstanceOf(RetryableError);
		});
	});

	it("never logs an upload URL or the upload token", async () => {
		const h = harness();
		await run(h, 20 * MIB);
		const logged = h.logs.join(" ");
		expect(logged).not.toContain("dms-uploads");
		expect(logged).not.toContain(FAKE_UPLOAD_TOKEN);
	});
});
