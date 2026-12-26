import { withTransaction } from "@app/db";
import { ProfileNotFoundError } from "@app/workspace";
import { z } from "zod";
import { cleanupWorkspaceMedia } from "../cleanup";
import {
	InvalidUploadError,
	StorageFullError,
	UnsupportedVideoTypeError,
	VideoTooLargeError,
	WorkspaceDeletingError,
} from "./errors";
import {
	MAX_VIDEO_BYTES,
	MAX_VIDEO_NAME_LENGTH,
	MAX_WORKSPACE_STORAGE_BYTES,
	PART_SIZE_BYTES,
	partCountFor,
	VIDEO_EXTENSIONS,
} from "./limits";
import { logVideoEvent } from "./log";
import { type MediaEnv, videoKey } from "./video-store";

export const BeginUploadInput = z.object({
	profileId: z.string(),
	fileName: z.string().max(1000),
	sizeBytes: z.number().int().positive(),
});

export type BeginUploadResult = {
	videoId: string;
	partSizeBytes: number;
	partCount: number;
};

/** The file name as shown: any path removed, at most 200 characters. */
export function displayName(fileName: string): string {
	const base = fileName.split(/[\\/]/).pop() ?? "";
	return base.trim().slice(0, MAX_VIDEO_NAME_LENGTH);
}

/**
 * Start an upload: check the file, lock the workspace row, check the storage limit, create the
 * R2 multipart upload and insert the `uploading` row, all in one transaction.
 */
export async function beginUpload(input: {
	env: MediaEnv;
	workspaceId: string;
	profileId: string;
	fileName: string;
	sizeBytes: number;
	requestId?: string;
}): Promise<BeginUploadResult> {
	const parsed = BeginUploadInput.safeParse({
		profileId: input.profileId,
		fileName: input.fileName,
		sizeBytes: input.sizeBytes,
	});
	if (!parsed.success) throw new InvalidUploadError();
	const { fileName, sizeBytes } = parsed.data;
	const name = displayName(fileName);
	const lower = fileName.trim().toLowerCase();
	if (
		name.length === 0 ||
		!VIDEO_EXTENSIONS.some((extension) => lower.endsWith(extension))
	) {
		throw new UnsupportedVideoTypeError();
	}
	if (sizeBytes > MAX_VIDEO_BYTES) throw new VideoTooLargeError();
	const profileId = z.uuid().safeParse(parsed.data.profileId);
	if (!profileId.success) throw new ProfileNotFoundError();

	await cleanupWorkspaceMedia({
		env: input.env,
		workspaceId: input.workspaceId,
	});

	const videoId = crypto.randomUUID();
	const key = videoKey(input.workspaceId, videoId);
	let uploadId: string | null = null;
	try {
		await withTransaction(async (tx) => {
			const workspace = await tx.query(
				`SELECT (deletion_requested_at IS NOT NULL) AS deleting
				FROM workspace WHERE id = $1 FOR UPDATE`,
				[input.workspaceId],
			);
			if (workspace.rows.length === 0) throw new InvalidUploadError();
			if (workspace.rows[0]?.deleting === true) {
				throw new WorkspaceDeletingError();
			}
			const profile = await tx.query(
				`SELECT 1 FROM profile WHERE id = $1 AND workspace_id = $2`,
				[profileId.data, input.workspaceId],
			);
			if (profile.rows.length === 0) throw new ProfileNotFoundError();
			const used = await tx.query(
				`SELECT COALESCE(sum(size_bytes), 0)::double precision AS used
				FROM video WHERE workspace_id = $1`,
				[input.workspaceId],
			);
			const usedBytes = z.number().parse(used.rows[0]?.used);
			if (usedBytes + sizeBytes > MAX_WORKSPACE_STORAGE_BYTES) {
				throw new StorageFullError();
			}
			const upload = await input.env.MEDIA.createMultipartUpload(key);
			uploadId = upload.uploadId;
			await tx.query(
				`INSERT INTO video (id, workspace_id, profile_id, name, status, r2_key, upload_id, part_size_bytes, size_bytes)
				VALUES ($1, $2, $3, $4, 'uploading', $5, $6, $7, $8)`,
				[
					videoId,
					input.workspaceId,
					profileId.data,
					name,
					key,
					upload.uploadId,
					PART_SIZE_BYTES,
					sizeBytes,
				],
			);
		});
	} catch (error) {
		if (uploadId !== null) {
			await input.env.MEDIA.resumeMultipartUpload(key, uploadId)
				.abort()
				.catch(() => undefined);
		}
		throw error;
	}
	logVideoEvent("video_upload_started", {
		workspaceId: input.workspaceId,
		videoId,
		requestId: input.requestId,
	});
	return {
		videoId,
		partSizeBytes: PART_SIZE_BYTES,
		partCount: partCountFor(sizeBytes),
	};
}
