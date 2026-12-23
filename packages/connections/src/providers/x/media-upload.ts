import { z } from "zod";
import type { PublishCtx, VideoSource } from "../../contract/types";
import { PermanentError } from "../../errors";
import { bearerAuthorization, callX, callXIgnoringBody } from "./x-api";

export const MEDIA_UPLOAD_URL = "https://api.x.com/2/media/upload";

/** Bytes of one segment. */
export const SEGMENT_BYTES = 4 * 1024 * 1024;
/** Segments one `append <n>` step sends: one segment is read at a time (a segment is held about three times while it is sent: buffer, blob, request). */
export const SEGMENTS_PER_STEP = 4;

const MediaId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const InitializeAnswer = z.object({ data: z.object({ id: MediaId }) });

export const ProcessingInfo = z.object({
	state: z.enum(["pending", "in_progress", "succeeded", "failed"]),
	check_after_secs: z.number().min(0).optional(),
	error: z
		.object({
			code: z.number().optional(),
			name: z.string().max(200).optional(),
			message: z.string().max(2000).optional(),
		})
		.optional(),
});
export type ProcessingInfo = z.infer<typeof ProcessingInfo>;

const FinalizeAnswer = z.object({
	data: z.object({ processing_info: ProcessingInfo.optional() }),
});

export const StatusAnswer = z.object({
	data: z.object({ processing_info: ProcessingInfo.optional() }),
});

/** Segments the video has: the last one is shorter. */
export function segmentCount(sizeBytes: number): number {
	return Math.ceil(sizeBytes / SEGMENT_BYTES);
}

/** Append steps the video needs. */
export function appendStepCount(sizeBytes: number): number {
	return Math.ceil(segmentCount(sizeBytes) / SEGMENTS_PER_STEP);
}

/** The segment indexes of append step `step` (1-based). */
export function segmentsOfStep(sizeBytes: number, step: number): number[] {
	const total = segmentCount(sizeBytes);
	const first = (step - 1) * SEGMENTS_PER_STEP;
	const last = Math.min(total, first + SEGMENTS_PER_STEP);
	const indexes: number[] = [];
	for (let index = first; index < last; index++) indexes.push(index);
	return indexes;
}

function auth(accessToken: string): Record<string, string> {
	return { authorization: bearerAuthorization(accessToken) };
}

/** `POST /2/media/upload/initialize`: the media id. */
export async function initializeUpload(
	ctx: PublishCtx,
	accessToken: string,
	video: VideoSource,
): Promise<string> {
	const answer = await callX(
		ctx,
		{
			url: `${MEDIA_UPLOAD_URL}/initialize`,
			method: "POST",
			headers: { ...auth(accessToken), "content-type": "application/json" },
			body: JSON.stringify({
				media_type: "video/mp4",
				total_bytes: video.sizeBytes,
				media_category: "tweet_video",
			}),
		},
		InitializeAnswer,
	);
	return answer.data.id;
}

async function readSegment(
	video: VideoSource,
	index: number,
): Promise<ArrayBuffer> {
	const offset = index * SEGMENT_BYTES;
	const length = Math.min(SEGMENT_BYTES, video.sizeBytes - offset);
	const stream = await video.read({ offset, length });
	const bytes = await new Response(stream).arrayBuffer();
	if (bytes.byteLength !== length) {
		throw new PermanentError({
			message: "The video source returned fewer bytes than asked.",
			userMessage: "The video could not be read for the upload.",
		});
	}
	return bytes;
}

/** `POST /2/media/upload/<id>/append` for each index in order, as multipart with the raw bytes. A failure throws and the step sends them all again with the same indexes. */
export async function appendSegments(
	ctx: PublishCtx,
	accessToken: string,
	input: { mediaId: string; video: VideoSource; indexes: number[] },
): Promise<void> {
	for (const index of input.indexes) {
		const bytes = await readSegment(input.video, index);
		const form = new FormData();
		form.set("segment_index", String(index));
		form.set(
			"media",
			new Blob([bytes], { type: "application/octet-stream" }),
			"segment",
		);
		await callXIgnoringBody(ctx, {
			url: `${MEDIA_UPLOAD_URL}/${encodeURIComponent(input.mediaId)}/append`,
			method: "POST",
			headers: auth(accessToken),
			body: form,
		});
	}
}

/** `POST /2/media/upload/<id>/finalize`: X's processing info, or undefined when the video needs no processing. */
export async function finalizeUpload(
	ctx: PublishCtx,
	accessToken: string,
	mediaId: string,
): Promise<ProcessingInfo | undefined> {
	const answer = await callX(
		ctx,
		{
			url: `${MEDIA_UPLOAD_URL}/${encodeURIComponent(mediaId)}/finalize`,
			method: "POST",
			headers: auth(accessToken),
		},
		FinalizeAnswer,
	);
	return answer.data.processing_info;
}
