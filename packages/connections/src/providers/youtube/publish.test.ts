import { describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import {
	createFakeUploadServer,
	FAKE_VIDEO_ID,
	type FakeUploadServer,
} from "./fake-upload-server";
import { publish } from "./publish";
import { PART_BYTES } from "./resumable";
import {
	fakeVideoSource,
	patternChecksum,
	streamedVideoSource,
	VALID_YOUTUBE_OPTIONS,
	youtubeCred,
	youtubeCtx,
	youtubePublishInput,
} from "./test-support";

const MIB = 1024 * 1024;
const SESSION = "upload_id=fake-session-0001";

function run(
	server: FakeUploadServer,
	input = youtubePublishInput(),
	ctxOverrides: Parameters<typeof youtubeCtx>[0] = {},
) {
	return publish(
		youtubeCtx({ fetch: server.fetch, ...ctxOverrides }),
		input,
		youtubeCred(),
	);
}

async function failureOf(call: Promise<unknown>): Promise<unknown> {
	try {
		await call;
	} catch (error) {
		return error;
	}
	return undefined;
}

describe("publish", () => {
	it("uploads a 20 MiB video as 3 parts and returns the video id and watch URL", async () => {
		const server = createFakeUploadServer({ token: "fake-access-token" });
		const video = streamedVideoSource(20 * MIB);

		const result = await run(
			server,
			youtubePublishInput("key-1", { video, caption: "my caption" }),
		);

		expect(result).toEqual({
			externalPostId: FAKE_VIDEO_ID,
			url: `https://www.youtube.com/watch?v=${FAKE_VIDEO_ID}`,
		});
		const total = 20 * MIB;
		expect(
			server.calls
				.filter((call) => call.kind === "part")
				.map((c) => c.contentRange),
		).toEqual([
			`bytes 0-${8 * MIB - 1}/${total}`,
			`bytes ${8 * MIB}-${16 * MIB - 1}/${total}`,
			`bytes ${16 * MIB}-${total - 1}/${total}`,
		]);
		expect(
			server.calls
				.filter((call) => call.kind === "part")
				.map((c) => c.contentLength),
		).toEqual([String(8 * MIB), String(8 * MIB), String(4 * MIB)]);
		expect(video.reads).toEqual([
			{ offset: 0, length: 8 * MIB },
			{ offset: 8 * MIB, length: 8 * MIB },
			{ offset: 16 * MIB, length: 4 * MIB },
		]);
		expect(server.received()).toBe(total);
		expect(server.checksum()).toBe(patternChecksum(total));
		expect(server.videos()).toBe(1);
		expect(PART_BYTES % (256 * 1024)).toBe(0);
	});

	it("sends the insert request with the user's title, caption, privacy and answers", async () => {
		const server = createFakeUploadServer();

		await run(
			server,
			youtubePublishInput("key-2", {
				caption: "line one\nline two",
				options: {
					title: "A title",
					privacy: "private",
					madeForKids: "yes",
					notifySubscribers: false,
				},
				video: fakeVideoSource(new Uint8Array(10), {
					contentType: "video/quicktime",
				}),
			}),
		);

		const [insert] = server.inserts;
		expect(insert?.body).toEqual({
			snippet: {
				title: "A title",
				description: "line one\nline two",
				categoryId: "22",
			},
			status: { privacyStatus: "private", selfDeclaredMadeForKids: true },
		});
		expect(insert?.query.get("uploadType")).toBe("resumable");
		expect(insert?.query.get("part")).toBe("snippet,status");
		expect(insert?.query.get("notifySubscribers")).toBe("false");
		expect(insert?.headers.get("x-upload-content-length")).toBe("10");
		expect(insert?.headers.get("x-upload-content-type")).toBe(
			"video/quicktime",
		);
		expect(insert?.headers.get("authorization")).toBe(
			"Bearer fake-access-token",
		);
	});

	it.each([
		["public", "no", false],
		["unlisted", "yes", true],
		["private", "no", false],
	] as const)(
		"sends privacy %s and made for kids %s exactly as chosen",
		async (privacy, kids, expected) => {
			const server = createFakeUploadServer();

			await run(
				server,
				youtubePublishInput("key", {
					options: { ...VALID_YOUTUBE_OPTIONS, privacy, madeForKids: kids },
				}),
			);

			expect(server.inserts[0]?.body).toMatchObject({
				status: { privacyStatus: privacy, selfDeclaredMadeForKids: expected },
			});
			expect(server.inserts[0]?.query.get("notifySubscribers")).toBe("true");
		},
	);

	it("continues from YouTube's byte when a part step runs again (the run again sends the last part, not part 2)", async () => {
		const server = createFakeUploadServer();
		const video = streamedVideoSource(20 * MIB);
		const names: string[] = [];

		await run(server, youtubePublishInput("key", { video }), {
			step: async (name, fn) => {
				names.push(name);
				const first = await fn();
				return name === "upload part 2" ? fn() : first;
			},
		});

		expect(names).toEqual([
			"check",
			"start upload",
			"upload part 1",
			"upload part 2",
		]);
		expect(video.reads).toEqual([
			{ offset: 0, length: 8 * MIB },
			{ offset: 8 * MIB, length: 8 * MIB },
			{ offset: 16 * MIB, length: 4 * MIB },
		]);
		expect(server.received()).toBe(20 * MIB);
		expect(server.videos()).toBe(1);
	});

	it("gives up when YouTube never moves forward", async () => {
		const server = createFakeUploadServer({
			fail: { part: () => new Response(null, { status: 308 }) },
		});

		const error = await failureOf(run(server));

		expect(error).toBeInstanceOf(PermanentError);
		expect(server.calls.filter((call) => call.kind === "part")).toHaveLength(
			12,
		);
	});
});

describe("the video", () => {
	it("passes a PermanentError from video.read through unchanged", async () => {
		const gone = new PermanentError({
			message: "gone",
			userMessage: "The video is no longer in the library.",
		});
		const server = createFakeUploadServer();
		const video = fakeVideoSource(new Uint8Array(10), {
			read: async () => {
				throw gone;
			},
		});

		const error = await failureOf(
			run(server, youtubePublishInput("key", { video })),
		);

		expect(error).toBe(gone);
	});

	it("passes a PermanentError thrown in the middle of the stream through", async () => {
		const gone = new PermanentError({
			message: "gone",
			userMessage: "The video is no longer in the library.",
		});
		const server = createFakeUploadServer();
		const video = fakeVideoSource(new Uint8Array(10), {
			read: async () =>
				new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(new Uint8Array(4));
						controller.error(gone);
					},
				}),
		});

		const error = await failureOf(
			run(server, youtubePublishInput("key", { video })),
		);

		expect(error).toBe(gone);
		expect(server.videos()).toBe(0);
	});

	it("refuses an empty video and options that are not valid before any call", async () => {
		const server = createFakeUploadServer();

		const empty = await failureOf(
			run(
				server,
				youtubePublishInput("key", {
					video: fakeVideoSource(new Uint8Array(0)),
				}),
			),
		);
		const invalid = await failureOf(
			run(server, youtubePublishInput("key", { options: { title: "x" } })),
		);

		expect(empty).toBeInstanceOf(PermanentError);
		expect(invalid).toBeInstanceOf(PermanentError);
		expect(server.calls).toHaveLength(0);
	});
});

describe("the session address", () => {
	it.each([
		[
			"a host that is not Google",
			"https://evil.example/upload/youtube/v3/videos?upload_id=x",
		],
		[
			"plain http",
			"http://www.googleapis.com/upload/youtube/v3/videos?upload_id=x",
		],
		[
			"a path outside uploads",
			"https://www.googleapis.com/youtube/v3/videos?upload_id=x",
		],
		[
			"a name and password",
			"https://a:b@www.googleapis.com/upload/youtube/v3/videos?upload_id=x",
		],
		[
			"a port",
			"https://www.googleapis.com:8443/upload/youtube/v3/videos?upload_id=x",
		],
		["text that is not an address", "not a url with secret-session-text"],
	])("refuses %s and never repeats it", async (_name, location) => {
		const server = createFakeUploadServer({ location });

		const error = await failureOf(run(server));

		expect(error).toBeInstanceOf(PermanentError);
		const texts = [
			(error as PermanentError).message,
			(error as PermanentError).userMessage,
		].join(" ");
		expect(texts).not.toContain(location);
		expect(texts).not.toContain("secret-session-text");
		expect(server.calls.map((call) => call.kind)).toEqual(["start"]);
	});

	it("accepts an upload.googleapis.com session", async () => {
		const server = createFakeUploadServer({
			location: `https://upload.googleapis.com/upload/youtube/v3/videos?${SESSION}`,
		});
		const wrapped = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			const url = new URL(request.url);
			if (url.hostname === "upload.googleapis.com")
				url.hostname = "www.googleapis.com";
			return server.fetch(new Request(url, request));
		}) as typeof fetch;

		const result = await publish(
			youtubeCtx({ fetch: wrapped }),
			youtubePublishInput(),
			youtubeCred(),
		);

		expect(result.externalPostId).toBe(FAKE_VIDEO_ID);
	});

	it("never appears in a log line, a step name or an error", async () => {
		const server = createFakeUploadServer();
		const lines: string[] = [];
		const names: string[] = [];

		await run(server, youtubePublishInput(), {
			log: (...args: unknown[]) => lines.push(JSON.stringify(args)),
			step: (name, fn) => {
				names.push(name);
				return fn();
			},
		});

		expect([...lines, ...names].join(" ")).not.toContain("fake-session-0001");
	});
});

describe("Google's answers", () => {
	it("an upload limit 403 is a RetryableError, not a reconnect", async () => {
		const server = createFakeUploadServer({
			fail: {
				start: () =>
					Response.json(
						{ error: { errors: [{ reason: "uploadLimitExceeded" }] } },
						{ status: 403 },
					),
			},
		});
		expect(await failureOf(run(server))).toBeInstanceOf(RetryableError);
	});

	it("a Range header that cannot be read is not taken as byte 0", async () => {
		const server = createFakeUploadServer({
			fail: {
				status: () =>
					new Response(null, { status: 308, headers: { range: "junk" } }),
			},
		});
		expect(await failureOf(run(server))).toBeInstanceOf(RetryableError);
		expect(server.calls.filter((c) => c.kind === "part")).toHaveLength(0);
	});
});

describe("a refused insert", () => {
	it("gives a PermanentError with the reason as a sentence", async () => {
		const server = createFakeUploadServer({
			fail: {
				start: () =>
					Response.json(
						{
							error: { code: 400, errors: [{ reason: "invalidDescription" }] },
						},
						{ status: 400 },
					),
			},
		});

		const error = await failureOf(run(server));

		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(
			"YouTube refused the video: invalid description.",
		);
	});

	it("gives a plain sentence when Google names no reason", async () => {
		const server = createFakeUploadServer({
			fail: { start: () => new Response("nope", { status: 400 }) },
		});

		const error = await failureOf(run(server));

		expect((error as PermanentError).userMessage).toBe(
			"YouTube refused the video.",
		);
	});
});

type Failure = "401" | "403" | "429" | "500" | "network" | "400";
type Target = "start upload" | "status query" | "upload part";

function failureFor(failure: Failure): Response | Error {
	if (failure === "network") return new Error("socket closed");
	if (failure === "429") {
		return new Response("{}", {
			status: 429,
			headers: { "retry-after": "30" },
		});
	}
	if (failure === "403") {
		return Response.json(
			{ error: { errors: [{ reason: "forbidden" }] } },
			{ status: 403 },
		);
	}
	return Response.json({ error: { errors: [] } }, { status: Number(failure) });
}

function serverFailing(target: Target, failure: Failure): FakeUploadServer {
	const fail = () => failureFor(failure);
	return createFakeUploadServer({
		fail: {
			start: target === "start upload" ? fail : undefined,
			status: target === "status query" ? fail : undefined,
			part: target === "upload part" ? fail : undefined,
		},
	});
}

describe("per-step error table", () => {
	const table: [Target, Failure, (error: unknown) => void][] = [];
	const retryable = (seconds?: number) => (error: unknown) => {
		expect(error).toBeInstanceOf(RetryableError);
		if (seconds !== undefined) {
			expect((error as RetryableError).retryAfterSeconds).toBe(seconds);
		}
	};
	const reconnect = (error: unknown) =>
		expect(error).toBeInstanceOf(ReconnectNeededError);
	const permanent = (error: unknown) =>
		expect(error).toBeInstanceOf(PermanentError);

	table.push(
		["start upload", "401", reconnect],
		["start upload", "403", reconnect],
		["start upload", "429", retryable(30)],
		["start upload", "500", retryable()],
		["start upload", "network", retryable()],
		["start upload", "400", permanent],
		["status query", "401", retryable(601)],
		["status query", "429", retryable(30)],
		["status query", "500", retryable()],
		["status query", "network", retryable()],
		["status query", "400", permanent],
		["upload part", "401", retryable(601)],
		["upload part", "429", retryable(30)],
		["upload part", "500", retryable()],
		["upload part", "network", retryable()],
		["upload part", "400", permanent],
	);

	for (const [target, failure, check] of table) {
		it(`${target}: ${failure}`, async () => {
			const server = serverFailing(target, failure);

			const error = await failureOf(run(server));

			check(error);
			const texts = [
				(error as Error).message,
				(error as PermanentError).userMessage ?? "",
			].join(" ");
			expect(texts).not.toContain("fake-access-token");
			expect(texts).not.toContain("fake-session-0001");
			expect(server.videos()).toBe(0);
		});
	}

	it("a failure of the last part leaves no video made and the next try finishes it", async () => {
		let fail = true;
		const server = createFakeUploadServer({
			fail: {
				part: () => {
					if (!fail) return undefined;
					fail = false;
					return new Response(null, { status: 503 });
				},
			},
		});

		const first = await failureOf(run(server));
		const second = await run(server);

		expect(first).toBeInstanceOf(RetryableError);
		expect(second.externalPostId).toBe(FAKE_VIDEO_ID);
		expect(server.videos()).toBe(1);
	});
});
