import type { AdapterCtx, VideoSource } from "../../contract/types";
import { isTypedError, PermanentError, RetryableError } from "../../errors";

const MIB = 1024 * 1024;

/** The chunk size of every chunk but the last, which takes the rest. */
export const CHUNK_BYTES = 16 * MIB;

/** The hosts TikTok's `upload_url` may name. Anything else is refused before a byte is sent. */
const UPLOAD_HOSTS = new Set(["open-upload.tiktokapis.com"]);

export type ChunkPlan = { chunkSize: number; totalChunks: number };

/**
 * `total_chunk_count` is floor(size / 16 MiB), at least 1, and the last chunk takes the rest. A video of one chunk sends its own
 * size as `chunk_size`.
 */
export function planChunks(sizeBytes: number): ChunkPlan {
	const totalChunks = Math.max(1, Math.floor(sizeBytes / CHUNK_BYTES));
	return {
		chunkSize: totalChunks === 1 ? sizeBytes : CHUNK_BYTES,
		totalChunks,
	};
}

/** The byte range of chunk `n` (1 based). */
export function chunkRange(
	plan: ChunkPlan,
	sizeBytes: number,
	n: number,
): { offset: number; length: number } {
	const offset = (n - 1) * plan.chunkSize;
	const length = n === plan.totalChunks ? sizeBytes - offset : plan.chunkSize;
	return { offset, length };
}

function refuse(message: string): PermanentError {
	return new PermanentError({
		message,
		userMessage: "TikTok did not accept the upload.",
	});
}

/** The `upload_url` as a URL, only when it is https on a TikTok upload host with no user info and no port. */
export function assertUploadUrl(value: string): URL {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw refuse("TikTok sent an upload address that is not a URL.");
	}
	if (
		url.protocol !== "https:" ||
		!UPLOAD_HOSTS.has(url.hostname) ||
		url.username !== "" ||
		url.password !== "" ||
		url.port !== ""
	) {
		throw refuse(
			"TikTok sent an upload address that is not a TikTok upload host.",
		);
	}
	return url;
}

/** The body as a stream of exactly `size` bytes, so the request carries a `Content-Length`. */
function fixedLength(
	stream: ReadableStream<Uint8Array>,
	size: number,
): { body: ReadableStream<Uint8Array>; failure: () => Promise<unknown> } {
	if (typeof FixedLengthStream === "undefined") {
		return { body: stream, failure: async () => undefined };
	}
	const fixed = new FixedLengthStream(size);
	const piping = stream.pipeTo(fixed.writable).then(
		() => undefined,
		(error: unknown) => error,
	);
	const settled = (): Promise<unknown> =>
		Promise.race([
			piping,
			new Promise<undefined>((resolve) => setTimeout(resolve, 100)),
		]);
	return { body: fixed.readable, failure: settled };
}

/**
 * Sends chunk `n` to TikTok's `upload_url`. The URL carries its own upload token, so no `Authorization` header goes
 * with it. A redirect is refused and the URL is never logged or put in a message. A `5xx`, a `429` and a network
 * failure are `RetryableError`: the same range is sent again.
 */
export async function uploadChunk(
	ctx: AdapterCtx,
	input: {
		uploadUrl: string;
		video: VideoSource;
		plan: ChunkPlan;
		n: number;
	},
): Promise<{ ok: true }> {
	const target = assertUploadUrl(input.uploadUrl);
	const size = input.video.sizeBytes;
	const { offset, length } = chunkRange(input.plan, size, input.n);
	const piped = fixedLength(await input.video.read({ offset, length }), length);
	const init: RequestInit & { duplex: "half" } = {
		method: "PUT",
		headers: {
			"content-type": input.video.contentType,
			"content-length": String(length),
			"content-range": `bytes ${offset}-${offset + length - 1}/${size}`,
		},
		body: piped.body,
		duplex: "half",
		redirect: "manual",
	};
	let response: Response;
	try {
		response = await ctx.fetch(new Request(target, init));
	} catch {
		const source = await piped.failure();
		if (isTypedError(source)) throw source;
		throw new RetryableError({ message: "TikTok could not be reached." });
	}
	await response.body?.cancel();
	if (response.ok) return { ok: true };
	if (response.status === 429 || response.status >= 500) {
		throw new RetryableError({
			message: `TikTok answered the upload with status ${response.status}.`,
		});
	}
	throw refuse(
		`TikTok refused an upload chunk with status ${response.status}.`,
	);
}
