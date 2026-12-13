import { getDb } from "@app/db";
import { z } from "zod";
import { r2Reader } from "../probe/byte-reader";
import { UnreadableVideoError } from "../probe/errors";
import { probeVideo } from "../probe/probe-video";
import {
	UploadIncompleteError,
	VideoNotFoundError,
	WorkspaceDeletingError,
} from "./errors";
import { partCountFor } from "./limits";
import { logVideoEvent } from "./log";
import {
	getUploadRow,
	getVideo,
	type MediaEnv,
	type VideoRecord,
} from "./video-store";

export const CompleteUploadParts = z.array(
	z.object({
		partNumber: z.number().int().positive(),
		etag: z.string().min(1).max(200),
	}),
);

/**
 * Finish the upload: complete the multipart upload, check the object size, probe the file and
 * set the row `ready`. A file that cannot be read is deleted with its row and the reason is thrown
 * as UnreadableVideoError. Already `ready` returns the video, so a retry is harmless.
 */
export async function completeUpload(input: {
	env: MediaEnv;
	workspaceId: string;
	videoId: string;
	parts: { partNumber: number; etag: string }[];
	requestId?: string;
}): Promise<VideoRecord> {
	const row = await getUploadRow(input.workspaceId, input.videoId);
	if (row.status === "ready") return getVideo(input.workspaceId, row.id);
	if (row.deleting) throw new WorkspaceDeletingError();
	const parts = CompleteUploadParts.safeParse(input.parts);
	const count = partCountFor(row.sizeBytes);
	if (
		!parts.success ||
		parts.data.length !== count ||
		new Set(parts.data.map((part) => part.partNumber)).size !== count ||
		parts.data.some((part) => part.partNumber > count) ||
		row.uploadId === null
	) {
		throw new UploadIncompleteError();
	}
	const bucket = input.env.MEDIA;
	const discard = async (): Promise<void> => {
		await bucket.delete(row.r2Key).catch(() => undefined);
		await getDb().query(
			`DELETE FROM video WHERE id = $1 AND workspace_id = $2 AND status = 'uploading'`,
			[row.id, input.workspaceId],
		);
	};
	try {
		await bucket
			.resumeMultipartUpload(row.r2Key, row.uploadId)
			.complete([...parts.data].sort((a, b) => a.partNumber - b.partNumber));
	} catch {
		const current = await getUploadRow(input.workspaceId, row.id).catch(
			() => null,
		);
		if (current?.status === "ready") return getVideo(input.workspaceId, row.id);
		if (current === null) throw new VideoNotFoundError();
		throw new UploadIncompleteError();
	}
	const head = await bucket.head(row.r2Key);
	if (!head || head.size !== row.sizeBytes) {
		await discard();
		logVideoEvent("video_rejected", {
			workspaceId: input.workspaceId,
			videoId: row.id,
			requestId: input.requestId,
			reason: "size_mismatch",
		});
		throw new UploadIncompleteError();
	}
	try {
		const probe = await probeVideo(await r2Reader(bucket, row.r2Key));
		const updated = await getDb().query(
			`UPDATE video SET status = 'ready', upload_id = NULL, ready_at = now(),
				container = $3, duration_seconds = $4, width = $5, height = $6,
				video_codec = $7, audio_codec = $8, frame_rate = $9
			WHERE id = $1 AND workspace_id = $2 AND status = 'uploading'`,
			[
				row.id,
				input.workspaceId,
				probe.container,
				probe.durationSeconds,
				probe.width,
				probe.height,
				probe.videoCodec,
				probe.audioCodec,
				probe.frameRate,
			],
		);
		if (updated.rowCount === 0) {
			const video = await getVideo(input.workspaceId, row.id);
			return video;
		}
	} catch (error) {
		if (error instanceof UnreadableVideoError) {
			await discard();
			logVideoEvent("video_rejected", {
				workspaceId: input.workspaceId,
				videoId: row.id,
				requestId: input.requestId,
				reason: error.reason,
			});
			throw error;
		}
		await discard().catch(() => undefined);
		throw error;
	}
	logVideoEvent("video_ready", {
		workspaceId: input.workspaceId,
		videoId: row.id,
		requestId: input.requestId,
	});
	return getVideo(input.workspaceId, row.id);
}
