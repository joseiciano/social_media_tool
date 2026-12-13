import {
	UploadPartSizeError,
	VideoNotUploadingError,
	WorkspaceDeletingError,
} from "./errors";
import { expectedPartSize } from "./limits";
import { logVideoEvent } from "./log";
import { getUploadRow, type MediaEnv } from "./video-store";

/**
 * Write one part. The size part `partNumber` must have comes from the declared file size, never
 * from the client: `contentLength` must match it, and the body is cut off at that length.
 * A part can be sent again and parts can arrive in any order.
 */
export async function uploadPart(input: {
	env: MediaEnv;
	workspaceId: string;
	videoId: string;
	partNumber: number;
	contentLength: number | null;
	body: ReadableStream<Uint8Array> | null;
	requestId?: string;
}): Promise<{ etag: string }> {
	const row = await getUploadRow(input.workspaceId, input.videoId);
	const fail = (reason: string, error: Error): never => {
		logVideoEvent("video_part_failed", {
			workspaceId: input.workspaceId,
			videoId: row.id,
			requestId: input.requestId,
			reason,
		});
		throw error;
	};
	if (row.deleting) fail("deleting", new WorkspaceDeletingError());
	if (row.status !== "uploading" || row.uploadId === null) {
		fail("not_uploading", new VideoNotUploadingError());
	}
	const expected = expectedPartSize(row.sizeBytes, input.partNumber);
	if (
		expected === null ||
		input.body === null ||
		input.contentLength !== expected
	) {
		fail("size", new UploadPartSizeError());
	}
	const length = expected as number;
	const uploadId = row.uploadId as string;
	const fixed = new FixedLengthStream(length);
	const piping = (input.body as ReadableStream<Uint8Array>).pipeTo(
		fixed.writable,
	);
	try {
		const uploaded = await input.env.MEDIA.resumeMultipartUpload(
			row.r2Key,
			uploadId,
		).uploadPart(input.partNumber, fixed.readable);
		await piping;
		return { etag: uploaded.etag };
	} catch (error) {
		piping.catch(() => undefined);
		const reason = error instanceof TypeError ? "size" : "storage";
		return fail(
			reason,
			reason === "size" ? new UploadPartSizeError() : toError(error),
		);
	}
}

function toError(error: unknown): Error {
	return error instanceof Error ? error : new Error(String(error));
}
