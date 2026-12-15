import type { Fetch } from "@atproto/oauth-client";
import { z } from "zod";
import type { VideoSource } from "../../contract/types";
import { isTypedError, PermanentError } from "../../errors";
import { REFUSED } from "./service-auth";
import { typedErrorOfResponse } from "./vendor-errors";

export const VIDEO_SERVICE = "https://video.bsky.app";
export const VIDEO_SERVICE_DID = "did:web:video.bsky.app";

const MESSAGE_MAX = 300;
const UNREADABLE = "Bluesky returned an answer we could not read.";

export const BlobRef = z.looseObject({
	$type: z.literal("blob"),
	ref: z.looseObject({ $link: z.string().min(1) }),
	mimeType: z.string().min(1),
	size: z.number().int().nonnegative(),
});
export type BlobRef = z.infer<typeof BlobRef>;

const UploadLimits = z.looseObject({
	canUpload: z.boolean(),
	message: z.string().optional(),
});
const JobStatus = z.looseObject({
	jobId: z.string().min(1).optional(),
	state: z.string(),
	blob: BlobRef.optional(),
	error: z.string().optional(),
	message: z.string().optional(),
});
const ErrorReply = z.looseObject({ message: z.string().optional() });
const UploadResult = z.looseObject({ jobId: z.string().min(1) });
const JobStatusReply = z.looseObject({ jobStatus: JobStatus });

function unreadable(): PermanentError {
	return new PermanentError({ message: UNREADABLE, userMessage: UNREADABLE });
}

async function readJson<S extends z.ZodType>(
	response: Response,
	schema: S,
): Promise<z.infer<S>> {
	let body: unknown;
	try {
		body = await response.json();
	} catch {
		throw unreadable();
	}
	const parsed = schema.safeParse(body);
	if (!parsed.success) throw unreadable();
	return parsed.data;
}

function sentence(text: string | undefined, fallback: string): string {
	const trimmed = text?.trim().slice(0, MESSAGE_MAX);
	return trimmed ? trimmed : fallback;
}

/** `app.bsky.video.getUploadLimits`. `canUpload: false` ends the post with Bluesky's own message. */
export async function getUploadLimits(
	fetch: Fetch,
	input: { token: string; nowMs: number },
): Promise<void> {
	const response = await fetch(
		`${VIDEO_SERVICE}/xrpc/app.bsky.video.getUploadLimits`,
		{ headers: { authorization: `Bearer ${input.token}` } },
	);
	if (!response.ok) {
		await response.body?.cancel();
		throw typedErrorOfResponse(response, input.nowMs, REFUSED);
	}
	const limits = await readJson(response, UploadLimits);
	if (!limits.canUpload) {
		throw new PermanentError({
			message: "Bluesky will not take a video from this account right now.",
			userMessage: sentence(
				limits.message,
				"Bluesky will not take a video from this account right now.",
			),
		});
	}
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
 * `app.bsky.video.uploadVideo`: streams `video.read()` with `Content-Length` = `video.sizeBytes`.
 * A 409 that names a job means Bluesky already has this video, and that job is used.
 */
export async function uploadVideo(
	fetch: Fetch,
	input: {
		token: string;
		did: string;
		name: string;
		video: VideoSource;
		nowMs: number;
	},
): Promise<string> {
	const body = await input.video.read();
	const query = new URLSearchParams({ did: input.did, name: input.name });
	const piped = fixedLength(body, input.video.sizeBytes);
	const init: RequestInit & { duplex: "half" } = {
		method: "POST",
		headers: {
			authorization: `Bearer ${input.token}`,
			"content-type": input.video.contentType,
			"content-length": String(input.video.sizeBytes),
		},
		body: piped.body,
		duplex: "half",
	};
	let response: Response;
	try {
		response = await fetch(
			`${VIDEO_SERVICE}/xrpc/app.bsky.video.uploadVideo?${query}`,
			init,
		);
	} catch (error) {
		const source = piped.failure();
		if (isTypedError(source)) throw source;
		throw error;
	}
	if (response.ok || response.status === 409) {
		const parsed = UploadResult.safeParse(
			await response.json().catch(() => undefined),
		);
		if (parsed.success) return parsed.data.jobId;
		if (response.ok) throw unreadable();
	}
	const refusal = await response
		.json()
		.then((value) => ErrorReply.safeParse(value))
		.catch(() => undefined);
	await response.body?.cancel().catch(() => undefined);
	throw typedErrorOfResponse(
		response,
		input.nowMs,
		sentence(refusal?.success ? refusal.data.message : undefined, REFUSED),
	);
}

export type JobProgress = { done: false } | { done: true; blob: BlobRef };

/**
 * `app.bsky.video.getJobStatus` (no token). A completed job gives the blob, a failed job is a
 * `PermanentError` with the job's message, and any other or unknown state means "not yet".
 */
export async function getJobStatus(
	fetch: Fetch,
	input: { jobId: string; nowMs: number },
): Promise<JobProgress> {
	const query = new URLSearchParams({ jobId: input.jobId });
	const response = await fetch(
		`${VIDEO_SERVICE}/xrpc/app.bsky.video.getJobStatus?${query}`,
	);
	if (!response.ok) {
		await response.body?.cancel();
		throw typedErrorOfResponse(response, input.nowMs, REFUSED);
	}
	const { jobStatus } = await readJson(response, JobStatusReply);
	if (jobStatus.state === "JOB_STATE_COMPLETED" && jobStatus.blob) {
		return { done: true, blob: jobStatus.blob };
	}
	if (jobStatus.state === "JOB_STATE_FAILED") {
		throw new PermanentError({
			message: "Bluesky could not process the video.",
			userMessage: sentence(
				jobStatus.message ?? jobStatus.error,
				"Bluesky could not process the video.",
			),
		});
	}
	return { done: false };
}
