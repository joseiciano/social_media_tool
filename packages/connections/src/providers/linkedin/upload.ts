import { z } from "zod";
import type { PublishCtx, VideoSource } from "../../contract/types";
import { isTypedError, PermanentError, RetryableError } from "../../errors";
import {
	LINKEDIN_UPLOAD_HOSTS,
	linkedinFetch,
	parseLinkedin,
	REST_URL,
	typedErrorOfResponse,
} from "./http";
import { authorUrn } from "./urn";
import { restHeaders } from "./version";

/** Parts one `upload parts <n>` step sends. */
export const PARTS_PER_STEP = 8;
const MAX_PARTS = 1000;

export type UploadPart = { firstByte: number; lastByte: number; url: string };

export type UploadPlan = {
	video: string;
	uploadToken: string;
	parts: UploadPart[];
};

function refused(message: string): PermanentError {
	return new PermanentError({
		message,
		userMessage: "LinkedIn refused the upload.",
	});
}

/**
 * An upload URL comes from LinkedIn's answer and is a capability to write to one upload. It must be https on
 * a known LinkedIn upload host, with no user info and no port. It is never put in a message or a log line.
 */
export function assertUploadUrl(value: string): string {
	let target: URL;
	try {
		target = new URL(value);
	} catch {
		throw refused("The upload address from LinkedIn is not valid.");
	}
	if (
		target.protocol !== "https:" ||
		!LINKEDIN_UPLOAD_HOSTS.has(target.hostname) ||
		target.username !== "" ||
		target.password !== "" ||
		target.port !== "" ||
		(target.hostname === "www.linkedin.com" &&
			!target.pathname.startsWith("/dms-uploads/"))
	) {
		throw refused(
			"The upload address from LinkedIn is not a LinkedIn upload address.",
		);
	}
	return target.toString();
}

const InitializeAnswer = z.object({
	value: z.object({
		video: z.string().regex(/^urn:li:video:[A-Za-z0-9_-]{1,100}$/),
		uploadToken: z.string().max(2000),
		uploadInstructions: z
			.array(
				z.object({
					uploadUrl: z.string().min(1).max(4000),
					firstByte: z.number().int().min(0),
					lastByte: z.number().int().min(0),
				}),
			)
			.min(1)
			.max(MAX_PARTS),
	}),
});

/** The instructed ranges must be in order and cover bytes 0 to size - 1 with no gap or overlap. */
function assertCovers(parts: UploadPart[], sizeBytes: number): void {
	let next = 0;
	for (const part of parts) {
		if (part.firstByte !== next || part.lastByte < part.firstByte) {
			throw refused("LinkedIn sent upload parts that do not fit the video.");
		}
		next = part.lastByte + 1;
	}
	if (next !== sizeBytes) {
		throw refused("LinkedIn sent upload parts that do not fit the video.");
	}
}

/** `POST /rest/videos?action=initializeUpload`: the video URN, the upload token and the instructed parts. */
export async function initializeUpload(
	ctx: PublishCtx,
	accessToken: string,
	input: { memberId: string; video: VideoSource },
): Promise<UploadPlan> {
	const response = await linkedinFetch(
		ctx,
		`${REST_URL}/videos?action=initializeUpload`,
		{
			method: "POST",
			headers: {
				...restHeaders(accessToken),
				"content-type": "application/json",
			},
			body: JSON.stringify({
				initializeUploadRequest: {
					owner: authorUrn(input.memberId),
					fileSizeBytes: input.video.sizeBytes,
					uploadCaptions: false,
					uploadThumbnail: false,
				},
			}),
		},
	);
	if (!response.ok) {
		await response.body?.cancel();
		throw typedErrorOfResponse(response, { connecting: false, now: ctx.now() });
	}
	const { value } = await parseLinkedin(response, InitializeAnswer);
	const parts = value.uploadInstructions.map((part) => ({
		firstByte: part.firstByte,
		lastByte: part.lastByte,
		url: assertUploadUrl(part.uploadUrl),
	}));
	assertCovers(parts, input.video.sizeBytes);
	return { video: value.video, uploadToken: value.uploadToken, parts };
}

/** The parts one step sends: `step` is 1-based. */
export function partsOfStep(parts: UploadPart[], step: number): UploadPart[] {
	return parts.slice((step - 1) * PARTS_PER_STEP, step * PARTS_PER_STEP);
}

export function stepCount(parts: UploadPart[]): number {
	return Math.ceil(parts.length / PARTS_PER_STEP);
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

/** `PUT` one part to its upload URL and return the `ETag`. The upload URL carries its own authority: no token is sent. */
async function putPart(
	ctx: PublishCtx,
	video: VideoSource,
	part: UploadPart,
): Promise<string> {
	const length = part.lastByte - part.firstByte + 1;
	const piped = fixedLength(
		await video.read({ offset: part.firstByte, length }),
		length,
	);
	const init: RequestInit & { duplex: "half" } = {
		method: "PUT",
		headers: {
			"content-type": "application/octet-stream",
			"content-length": String(length),
		},
		body: piped.body,
		duplex: "half",
	};
	let response: Response;
	try {
		response = await linkedinFetch(ctx, assertUploadUrl(part.url), init);
	} catch (error) {
		const source = piped.failure();
		if (isTypedError(source)) throw source;
		throw error;
	}
	if (!response.ok) {
		await response.body?.cancel();
		if (response.status === 429 || response.status >= 500) {
			throw typedErrorOfResponse(response, {
				connecting: false,
				now: ctx.now(),
			});
		}
		throw refused(
			`LinkedIn refused a video part with status ${response.status}.`,
		);
	}
	await response.body?.cancel();
	const etag = response.headers.get("etag");
	if (!etag) {
		throw new RetryableError({
			message: "LinkedIn sent no id for a video part.",
		});
	}
	return etag;
}

/** One `upload parts <n>` step: sends up to 8 parts in order and returns their ETags. A failed part fails the step, which sends them all again. */
export async function uploadParts(
	ctx: PublishCtx,
	video: VideoSource,
	parts: UploadPart[],
): Promise<string[]> {
	const etags: string[] = [];
	for (const part of parts) etags.push(await putPart(ctx, video, part));
	return etags;
}

/** `POST /rest/videos?action=finalizeUpload` with the ETags in part order. */
export async function finalizeUpload(
	ctx: PublishCtx,
	accessToken: string,
	input: { video: string; uploadToken: string; etags: string[] },
): Promise<void> {
	const response = await linkedinFetch(
		ctx,
		`${REST_URL}/videos?action=finalizeUpload`,
		{
			method: "POST",
			headers: {
				...restHeaders(accessToken),
				"content-type": "application/json",
			},
			body: JSON.stringify({
				finalizeUploadRequest: {
					video: input.video,
					uploadToken: input.uploadToken,
					uploadedPartIds: input.etags,
				},
			}),
		},
	);
	await response.body?.cancel();
	if (!response.ok) {
		throw typedErrorOfResponse(response, { connecting: false, now: ctx.now() });
	}
}
