import { describe, expect, it } from "vitest";
import type {
	Cred,
	FreshCredentialOptions,
	PublishCtx,
} from "../../contract/types";
import { REFRESH_WINDOW_MS } from "../../credentials/refresh";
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
import { publish, RENEW_SIGN_IN_WITHIN_MS } from "./publish";
import { nextByteOf } from "./resumable";
import {
	patternChecksum,
	streamedVideoSource,
	youtubeCred,
	youtubeCtx,
	youtubePublishInput,
	youtubeSecret,
} from "./test-support";

const MIB = 1024 * 1024;
const MINUTE = 60_000;

/**
 * A step runner like the job's: a `RetryableError` runs the step again (up to `tries`), and `after`
 * sees every step name once it has a result.
 */
function jobSteps(
	log: string[],
	options: { tries?: number; after?: (name: string) => void } = {},
) {
	return async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
		log.push(name);
		for (let attempt = 1; ; attempt++) {
			try {
				const value = await fn();
				options.after?.(name);
				return value;
			} catch (error) {
				if (error instanceof RetryableError && attempt < (options.tries ?? 3)) {
					continue;
				}
				throw error;
			}
		}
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

function publishWith(
	server: FakeUploadServer,
	size: number,
	ctx: Parameters<typeof youtubeCtx>[0] = {},
	cred = youtubeCred(),
) {
	const video = streamedVideoSource(size);
	const result = publish(
		youtubeCtx({ fetch: server.fetch, ...ctx }),
		youtubePublishInput("key", { video }),
		cred,
	);
	return { video, result };
}

describe("the Range header", () => {
	const next = (range?: string) =>
		nextByteOf(new Headers(range ? { range } : {}));

	it("no header means YouTube holds nothing", () => {
		expect(next()).toBe(0);
	});

	it("bytes=0-N means the next byte is N + 1, including 0-0", () => {
		expect(next("bytes=0-0")).toBe(1);
		expect(next("bytes=0-3145727")).toBe(3145728);
	});

	it("a header that is not a range from 0 is refused, never read as 0", () => {
		for (const bad of ["junk", "bytes=5-9", "bytes=0-", "bytes=0--1"]) {
			expect(() => next(bad)).toThrow(RetryableError);
		}
	});
});

describe("a part that fails in the middle", () => {
	it("resumes at the byte in Range: one video, every byte accepted once", async () => {
		const server = createFakeUploadServer({
			dropPart: (request) => (request === 2 ? 3 * MIB : undefined),
		});
		const log: string[] = [];
		const { video, result } = publishWith(server, 20 * MIB, {
			step: jobSteps(log),
		});

		expect(await result).toMatchObject({ externalPostId: FAKE_VIDEO_ID });

		expect(video.reads).toEqual([
			{ offset: 0, length: 8 * MIB },
			{ offset: 8 * MIB, length: 8 * MIB },
			{ offset: 11 * MIB, length: 8 * MIB },
			{ offset: 19 * MIB, length: 1 * MIB },
		]);
		expect(server.received()).toBe(20 * MIB);
		expect(server.checksum()).toBe(patternChecksum(20 * MIB));
		expect(server.videos()).toBe(1);
		expect(server.sessions()).toBe(1);
		expect(log).toEqual([
			"check",
			"start upload",
			"upload part 1",
			"upload part 2",
			"upload part 3",
		]);
	});

	it("a drop that leaves nothing sends the part again from byte 0 of that part", async () => {
		const server = createFakeUploadServer({
			dropPart: (request) => (request === 1 ? 0 : undefined),
		});
		const { video, result } = publishWith(server, 10 * MIB, {
			step: jobSteps([]),
		});

		await result;

		expect(video.reads[0]).toEqual({ offset: 0, length: 8 * MIB });
		expect(video.reads[1]).toEqual({ offset: 0, length: 8 * MIB });
		expect(server.checksum()).toBe(patternChecksum(10 * MIB));
		expect(server.videos()).toBe(1);
	});
});

describe("a lost final response", () => {
	it("the status query returns the finished video and no second video is made", async () => {
		const server = createFakeUploadServer({
			loseResponse: (request) => request === 3,
		});
		const { video, result } = publishWith(server, 20 * MIB, {
			step: jobSteps([]),
		});

		expect(await result).toEqual({
			externalPostId: FAKE_VIDEO_ID,
			url: `https://www.youtube.com/watch?v=${FAKE_VIDEO_ID}`,
		});

		expect(server.calls.filter((call) => call.kind === "part")).toHaveLength(3);
		expect(video.reads).toHaveLength(3);
		expect(server.videos()).toBe(1);
		expect(server.received()).toBe(20 * MIB);
	});
});

describe("a session YouTube forgot", () => {
	it("a 404 starts one new session and uploads from byte 0: one video", async () => {
		const server = createFakeUploadServer();
		const log: string[] = [];
		const { video, result } = publishWith(server, 20 * MIB, {
			step: jobSteps(log, {
				after: (name) => {
					if (name === "upload part 1") server.expireSession();
				},
			}),
		});

		expect(await result).toMatchObject({ externalPostId: FAKE_VIDEO_ID });

		expect(log).toEqual([
			"check",
			"start upload",
			"upload part 1",
			"upload part 2",
			"start upload (session 2)",
			"upload part 1 (session 2)",
			"upload part 2 (session 2)",
			"upload part 3 (session 2)",
		]);
		expect(video.reads.map((read) => read.offset)).toEqual([
			0,
			0,
			8 * MIB,
			16 * MIB,
		]);
		expect(server.sessions()).toBe(2);
		expect(server.videos()).toBe(1);
		expect(server.received()).toBe(20 * MIB);
		expect(server.checksum()).toBe(patternChecksum(20 * MIB));
	});

	it("a 404 on the part itself, not the status query, also starts a new session", async () => {
		let dropped = false;
		const server = createFakeUploadServer({
			fail: {
				part: () => {
					if (dropped) return undefined;
					dropped = true;
					return Response.json({ error: {} }, { status: 404 });
				},
			},
		});
		const log: string[] = [];
		const { result } = publishWith(server, 10 * MIB, { step: jobSteps(log) });

		await result;

		expect(log).toContain("start upload (session 2)");
		expect(server.videos()).toBe(1);
	});

	it("gives up with a PermanentError after two restarts", async () => {
		const server = createFakeUploadServer();
		const { result } = publishWith(server, 20 * MIB, {
			step: jobSteps([], {
				after: (name) => {
					if (name.startsWith("start upload")) server.expireSession();
				},
			}),
		});

		const error = await failureOf(result);

		expect(error).toBeInstanceOf(PermanentError);
		expect(server.sessions()).toBe(3);
		expect(server.videos()).toBe(0);
		const text = `${(error as Error).message} ${(error as PermanentError).userMessage}`;
		expect(text).not.toContain("fake-session-");
	});
});

describe("a fresh credential for each vendor step", () => {
	const now = new Date("2026-12-15T12:00:00Z");

	function withFresh(tokens: string[]) {
		const asked: Array<number | undefined> = [];
		const freshCredential: PublishCtx["freshCredential"] = async <T>(
			options?: FreshCredentialOptions,
		) => {
			asked.push(options?.minValidityMs);
			const token = tokens[Math.min(asked.length - 1, tokens.length - 1)];
			return youtubeCred({
				secret: { ...youtubeSecret(), accessToken: token ?? "none" },
			}) as unknown as Cred<T>;
		};
		return { asked, freshCredential };
	}

	it("asks for a token valid for the renewal window before the session and before every part, and never sleeps", async () => {
		const server = createFakeUploadServer();
		const sleeps: string[] = [];
		const { asked, freshCredential } = withFresh([
			"token-1",
			"token-2",
			"token-3",
			"token-4",
		]);
		const { result } = publishWith(server, 20 * MIB, {
			now: () => now,
			freshCredential,
			sleep: async (name) => {
				sleeps.push(name);
			},
		});

		await result;

		expect(sleeps).toEqual([]);
		expect(asked).toEqual([
			RENEW_SIGN_IN_WITHIN_MS,
			RENEW_SIGN_IN_WITHIN_MS,
			RENEW_SIGN_IN_WITHIN_MS,
			RENEW_SIGN_IN_WITHIN_MS,
		]);
		const inOrder = server.calls
			.map((call) => call.authorization)
			.filter((token, index, all) => token !== all[index - 1]);
		expect(inOrder).toEqual([
			"Bearer token-1",
			"Bearer token-2",
			"Bearer token-3",
			"Bearer token-4",
		]);
	});

	it("the renewal window is the one ctx.freshCredential is asked for: 10 minutes, wider than the core default", () => {
		expect(RENEW_SIGN_IN_WITHIN_MS).toBeGreaterThan(REFRESH_WINDOW_MS);
		expect(RENEW_SIGN_IN_WITHIN_MS).toBe(10 * MINUTE);
	});

	it("a retried part step asks again, so the retry carries the newer token", async () => {
		const server = createFakeUploadServer({
			dropPart: (request) => (request === 1 ? 3 * MIB : undefined),
		});
		const { freshCredential } = withFresh(["token-1", "token-2", "token-3"]);
		const { result } = publishWith(server, 10 * MIB, {
			freshCredential,
			step: jobSteps([]),
		});

		await result;

		const tokens = server.calls.map((call) => call.authorization);
		expect(tokens[0]).toBe("Bearer token-1");
		expect(new Set(tokens).size).toBeGreaterThan(1);
	});

	it("a sign-in that is gone ends the upload with ReconnectNeededError", async () => {
		const server = createFakeUploadServer();
		const { result } = publishWith(server, 20 * MIB, {
			freshCredential: async () => {
				throw new ReconnectNeededError({ message: "gone" });
			},
			step: async (_name, fn) => fn(),
		});

		expect(await failureOf(result)).toBeInstanceOf(ReconnectNeededError);
		expect(server.calls).toEqual([]);
	});

	it("keeps the cred it was given when the context has no freshCredential", async () => {
		const server = createFakeUploadServer();
		const { result } = publishWith(server, 2 * MIB);

		await result;

		expect(
			server.calls.every(
				(call) => call.authorization === "Bearer fake-access-token",
			),
		).toBe(true);
	});

	it("a 401 on a part gives RetryableError 601, and the run that follows sends its fresh credential", async () => {
		let rejected = false;
		const server = createFakeUploadServer({
			fail: {
				part: () => {
					if (rejected) return undefined;
					rejected = true;
					return Response.json({ error: {} }, { status: 401 });
				},
			},
		});
		const stale = youtubeCred();
		const first = publish(
			youtubeCtx({ fetch: server.fetch }),
			youtubePublishInput("key", { video: streamedVideoSource(2 * MIB) }),
			stale,
		);

		const error = await failureOf(first);
		expect(error).toBeInstanceOf(RetryableError);
		expect((error as RetryableError).retryAfterSeconds).toBe(601);

		const fresh = youtubeCred({
			secret: { ...stale.secret, accessToken: "fresh-token" },
		});
		const second = await publish(
			youtubeCtx({ fetch: server.fetch }),
			youtubePublishInput("key", { video: streamedVideoSource(2 * MIB) }),
			fresh,
		);

		expect(second.externalPostId).toBe(FAKE_VIDEO_ID);
		const secondRun = server.calls.slice(
			server.calls.findIndex(
				(call) => call.authorization === "Bearer fresh-token",
			),
		);
		expect(secondRun.length).toBeGreaterThan(0);
		expect(
			secondRun.every((call) => call.authorization === "Bearer fresh-token"),
		).toBe(true);
	});
});
