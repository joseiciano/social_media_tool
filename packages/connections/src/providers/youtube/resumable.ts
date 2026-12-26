import type { AdapterCtx, VideoSource } from "../../contract/types";
import {
	isTypedError,
	PermanentError,
	RetryableError,
	type TypedError,
} from "../../errors";
import {
	googleFetch,
	parseGoogle,
	reasonOf,
	typedErrorOfResponse,
	UPLOAD_URL,
} from "./google";
import {
	DAILY_QUOTA_REASONS,
	recordQuotaError,
	recordUploadStarted,
} from "./quota";
import { VideoResource } from "./video-resource";

/** One upload part: 8 MiB, a multiple of the 256 KiB step Google needs for every part but the last. */
export const PART_BYTES = 8 * 1024 * 1024;
export const GRANULE_BYTES = 256 * 1024;

/** A 401 on a part: the sign-in may only have run out during a long upload. The job sleeps, then reads a fresh token. */
const RENEW_WAIT_SECONDS = 601;

const SESSION_HOSTS = new Set(["www.googleapis.com", "upload.googleapis.com"]);

/** `expired` means YouTube no longer knows the session (`404`): the caller starts a new one and uploads from byte 0. */
export type PartResult =
	| { done: false; next: number }
	| { done: false; expired: true }
	| { done: true; videoId: string };

function refused(message: string): PermanentError {
	return new PermanentError({
		message,
		userMessage: "YouTube refused the upload.",
	});
}

/**
 * The session URI is a capability to upload to one session. It must be an https address on a Google
 * upload host. It is never put in a message or a log line.
 */
export function assertSessionUri(value: string): string {
	let target: URL;
	try {
		target = new URL(value);
	} catch {
		throw refused("The upload address from Google is not valid.");
	}
	if (
		target.protocol !== "https:" ||
		!SESSION_HOSTS.has(target.hostname) ||
		target.username !== "" ||
		target.password !== "" ||
		target.port !== "" ||
		!target.pathname.startsWith("/upload/")
	) {
		throw refused(
			"The upload address from Google is not a Google upload address.",
		);
	}
	return target.toString();
}

function bearer(token: string): Record<string, string> {
	return { authorization: `Bearer ${token}` };
}

/** The typed error of a failed answer; a daily quota refusal is logged first and waits until the next Pacific midnight. */
async function failureOf(
	ctx: AdapterCtx,
	response: Response,
): Promise<TypedError> {
	if (response.status === 403) {
		const reason = await reasonOf(response.clone());
		if (reason && DAILY_QUOTA_REASONS.has(reason)) await recordQuotaError(ctx);
	}
	return typedErrorOfResponse(response, {
		connecting: false,
		now: ctx.now(),
	});
}

/** The sentence for a `400` on `videos.insert`: the reason Google names, in words. */
async function insertRefusal(response: Response): Promise<PermanentError> {
	const reason = await reasonOf(response);
	const words =
		reason && /^[A-Za-z]{1,60}$/.test(reason)
			? reason.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()
			: undefined;
	const sentence = words
		? `YouTube refused the video: ${words}.`
		: "YouTube refused the video.";
	return new PermanentError({ message: sentence, userMessage: sentence });
}

/**
 * `videos.insert` with `uploadType=resumable`: opens an upload session and returns its URI.
 * A session creates no video, so this is safe to run again.
 */
export async function startSession(
	ctx: AdapterCtx,
	token: string,
	input: {
		body: unknown;
		video: VideoSource;
		notifySubscribers: boolean;
	},
): Promise<string> {
	const query = new URLSearchParams({
		uploadType: "resumable",
		part: "snippet,status",
		notifySubscribers: String(input.notifySubscribers),
	});
	const response = await googleFetch(ctx, `${UPLOAD_URL}?${query}`, {
		method: "POST",
		headers: {
			...bearer(token),
			"content-type": "application/json; charset=UTF-8",
			"x-upload-content-length": String(input.video.sizeBytes),
			"x-upload-content-type": input.video.contentType,
		},
		body: JSON.stringify(input.body),
	});
	if (!response.ok) {
		if (response.status === 400) throw await insertRefusal(response);
		throw await failureOf(ctx, response);
	}
	await response.body?.cancel();
	const location = response.headers.get("location");
	if (!location) throw refused("Google sent no upload address.");
	const sessionUri = assertSessionUri(location);
	await recordUploadStarted(ctx);
	return sessionUri;
}

/** The next byte YouTube wants, from a `Range: bytes=0-<last>` header; no header means it has nothing. */
export function nextByteOf(headers: Headers): number {
	const header = headers.get("range");
	if (header === null) return 0;
	const match = /^bytes=0-(\d+)$/.exec(header);
	if (!match) {
		throw new RetryableError({
			message: "YouTube sent a byte range that could not be read.",
		});
	}
	return Number(match[1]) + 1;
}

async function partFailure(
	ctx: AdapterCtx,
	response: Response,
): Promise<TypedError> {
	if (response.status === 401) {
		await response.body?.cancel();
		return new RetryableError({
			message: "Google rejected the sign-in during the upload.",
			retryAfterSeconds: RENEW_WAIT_SECONDS,
		});
	}
	return failureOf(ctx, response);
}

async function outcomeOf(
	ctx: AdapterCtx,
	response: Response,
	size: number,
): Promise<PartResult> {
	if (response.status === 404) {
		await response.body?.cancel();
		return { done: false, expired: true };
	}
	if (response.status === 308) {
		await response.body?.cancel();
		const next = nextByteOf(response.headers);
		if (next > size)
			throw refused("Google reported a byte past the end of the video.");
		return { done: false, next };
	}
	if (response.status === 200 || response.status === 201) {
		const resource = await parseGoogle(response, VideoResource);
		return { done: true, videoId: resource.id };
	}
	throw await partFailure(ctx, response);
}

/** The body as a stream of exactly `size` bytes, so the request carries a `Content-Length`. */
function fixedLength(
	stream: ReadableStream<Uint8Array>,
	size: number,
): { body: ReadableStream<Uint8Array>; failure: () => unknown } {
	if (typeof FixedLengthStream === "undefined") {
		return { body: stream, failure: () => undefined };
	}
	const fixed = new FixedLengthStream(size);
	let failure: unknown;
	stream.pipeTo(fixed.writable).catch((error: unknown) => {
		failure = error;
	});
	return { body: fixed.readable, failure: () => failure };
}

/**
 * One upload part. A status query first asks YouTube which byte it has, so a step that runs again
 * continues from YouTube's byte and never from its own count. Then up to 8 MiB streams from
 * `video.read({ offset, length })` with its own `Content-Range`. `308` means continue; `200` or `201`
 * carries the video resource.
 */
export async function uploadPart(
	ctx: AdapterCtx,
	token: string,
	input: { sessionUri: string; video: VideoSource },
): Promise<PartResult> {
	const sessionUri = assertSessionUri(input.sessionUri);
	const size = input.video.sizeBytes;

	const status = await googleFetch(
		ctx,
		sessionUri,
		{
			method: "PUT",
			headers: {
				...bearer(token),
				"content-length": "0",
				"content-range": `bytes */${size}`,
			},
		},
		{ resumeIncomplete: true },
	);
	if (status.status === 200 || status.status === 201 || status.status === 404) {
		return outcomeOf(ctx, status, size);
	}
	if (status.status !== 308) throw await partFailure(ctx, status);
	await status.body?.cancel();
	const start = nextByteOf(status.headers);
	if (start >= size) {
		throw new RetryableError({
			message: "YouTube has every byte but has not finished the video.",
		});
	}

	const remaining = size - start;
	const length =
		remaining > PART_BYTES ? PART_BYTES - (start % GRANULE_BYTES) : remaining;
	const piped = fixedLength(
		await input.video.read({ offset: start, length }),
		length,
	);
	const init: RequestInit & { duplex: "half" } = {
		method: "PUT",
		headers: {
			...bearer(token),
			"content-length": String(length),
			"content-range": `bytes ${start}-${start + length - 1}/${size}`,
			"content-type": input.video.contentType,
		},
		body: piped.body,
		duplex: "half",
	};
	let response: Response;
	try {
		response = await googleFetch(ctx, sessionUri, init, {
			resumeIncomplete: true,
		});
	} catch (error) {
		const source = piped.failure();
		if (isTypedError(source)) throw source;
		throw error;
	}
	return outcomeOf(ctx, response, size);
}
