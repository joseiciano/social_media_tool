import { getDb } from "@app/db";
import { VideoNotUploadingError } from "./errors";
import { logVideoEvent } from "./log";
import { getUploadRow, type MediaEnv } from "./video-store";

/** Abort the multipart upload and delete the row. Works while the workspace is being deleted. */
export async function cancelUpload(input: {
	env: MediaEnv;
	workspaceId: string;
	videoId: string;
	requestId?: string;
}): Promise<void> {
	const row = await getUploadRow(input.workspaceId, input.videoId);
	if (row.status !== "uploading") throw new VideoNotUploadingError();
	if (row.uploadId !== null) {
		await input.env.MEDIA.resumeMultipartUpload(row.r2Key, row.uploadId)
			.abort()
			.catch(() => undefined);
	}
	await getDb().query(
		`DELETE FROM video WHERE id = $1 AND workspace_id = $2 AND status = 'uploading'`,
		[row.id, input.workspaceId],
	);
	logVideoEvent("video_upload_cancelled", {
		workspaceId: input.workspaceId,
		videoId: row.id,
		requestId: input.requestId,
	});
}
