import { describe, expect, it } from "vitest";
import {
	UploadCancelledError,
	type UploadDeps,
	UploadFailedError,
	uploadVideo,
} from "./upload-video";

const PART = 10;

function file(size: number): File {
	return new File([new Uint8Array(size)], "clip.mp4", { type: "video/mp4" });
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status });
}

type Harness = {
	deps: UploadDeps;
	calls: { begin: number; complete: unknown[]; cancel: number };
	inFlight: { now: number; max: number };
	puts: number[];
};

/** `respond` decides each PUT; the default answers with an etag after a macrotask so parts overlap. */
function harness(
	size: number,
	respond?: (part: number, attempt: number) => Promise<Response> | Response,
): Harness {
	const state: Harness = {
		deps: undefined as unknown as UploadDeps,
		calls: { begin: 0, complete: [], cancel: 0 },
		inFlight: { now: 0, max: 0 },
		puts: [],
	};
	const attempts = new Map<number, number>();
	state.deps = {
		sleep: async () => undefined,
		beginUpload: async () => {
			state.calls.begin += 1;
			return {
				videoId: "v1",
				partSizeBytes: PART,
				partCount: Math.ceil(size / PART),
			};
		},
		completeUpload: async (input) => {
			state.calls.complete.push(input);
		},
		cancelUpload: async () => {
			state.calls.cancel += 1;
		},
		fetch: async (url, init) => {
			const part = Number(String(url).split("/").pop());
			const attempt = (attempts.get(part) ?? 0) + 1;
			attempts.set(part, attempt);
			state.puts.push(part);
			state.inFlight.now += 1;
			state.inFlight.max = Math.max(state.inFlight.max, state.inFlight.now);
			try {
				if (init?.signal?.aborted) throw new DOMException("x", "AbortError");
				if (respond) return await respond(part, attempt);
				await new Promise((resolve) => setTimeout(resolve, 5));
				return json({ etag: `etag-${part}` });
			} finally {
				state.inFlight.now -= 1;
			}
		},
	};
	return state;
}

function run(h: Harness, size: number, signal = new AbortController().signal) {
	const progress: number[] = [];
	const promise = uploadVideo({
		file: file(size),
		profileId: "p1",
		signal,
		onProgress: (value) => progress.push(value),
		deps: h.deps,
	});
	return { promise, progress };
}

describe("uploadVideo", () => {
	it("sends at most 3 parts at a time and completes with every etag in order", async () => {
		const h = harness(85);
		const { promise, progress } = run(h, 85);
		await expect(promise).resolves.toBe("v1");
		expect(h.inFlight.max).toBe(3);
		expect(h.puts).toHaveLength(9);
		expect(h.calls.complete).toEqual([
			{
				videoId: "v1",
				parts: Array.from({ length: 9 }, (_, i) => ({
					partNumber: i + 1,
					etag: `etag-${i + 1}`,
				})),
			},
		]);
		expect(progress.at(-1)).toBe(1);
		expect(h.calls.cancel).toBe(0);
	});

	it("tries a part that fails twice a third time and the upload completes", async () => {
		const h = harness(30, (part, attempt) =>
			part === 2 && attempt < 3
				? json({ error: { message: "x" } }, 500)
				: json({ etag: `etag-${part}` }),
		);
		await expect(run(h, 30).promise).resolves.toBe("v1");
		expect(h.puts.filter((part) => part === 2)).toHaveLength(3);
		expect(h.calls.cancel).toBe(0);
	});

	it("fails the upload when a part fails 3 times and cancels once with the server sentence", async () => {
		const h = harness(30, (part) =>
			part === 2
				? json({ error: { message: "Your storage is full." } }, 409)
				: json({ etag: `etag-${part}` }),
		);
		const error = await run(h, 30).promise.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(UploadFailedError);
		expect((error as Error).message).toBe("Your storage is full.");
		expect(h.puts.filter((part) => part === 2)).toHaveLength(3);
		expect(h.calls.cancel).toBe(1);
		expect(h.calls.complete).toEqual([]);
	});

	it("aborting cancels the upload once, stops sending and rejects as cancelled", async () => {
		const abort = new AbortController();
		const h = harness(100);
		h.deps.fetch = (_url, init) =>
			new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () =>
					reject(new DOMException("aborted", "AbortError")),
				);
			});
		const { promise } = run(h, 100, abort.signal);
		await new Promise((resolve) => setTimeout(resolve, 10));
		abort.abort();
		await expect(promise).rejects.toBeInstanceOf(UploadCancelledError);
		expect(h.calls.cancel).toBe(1);
		expect(h.calls.complete).toEqual([]);
	});

	it("aborting while begin is pending sends no part and cancels once", async () => {
		const abort = new AbortController();
		const h = harness(100);
		let finishBegin: () => void = () => undefined;
		const begin = h.deps.beginUpload;
		h.deps.beginUpload = async (input) => {
			await new Promise<void>((resolve) => {
				finishBegin = resolve;
			});
			return begin(input);
		};
		const { promise } = run(h, 100, abort.signal);
		await new Promise((resolve) => setTimeout(resolve, 5));
		abort.abort();
		finishBegin();
		await expect(promise).rejects.toBeInstanceOf(UploadCancelledError);
		expect(h.puts).toEqual([]);
		expect(h.calls.cancel).toBe(1);
	});

	it("a signal that is already aborted begins nothing", async () => {
		const abort = new AbortController();
		abort.abort();
		const h = harness(10);
		await expect(run(h, 10, abort.signal).promise).rejects.toBeInstanceOf(
			UploadCancelledError,
		);
		expect(h.calls.begin).toBe(0);
	});

	it("a failed complete cancels once and rethrows the error", async () => {
		const h = harness(10);
		h.deps.completeUpload = async () => {
			throw new Error("unreadable");
		};
		await expect(run(h, 10).promise).rejects.toThrow("unreadable");
		expect(h.calls.cancel).toBe(1);
	});
});
