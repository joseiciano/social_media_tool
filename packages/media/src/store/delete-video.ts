import { withTransaction } from "@app/db";
import { z } from "zod";
import { countVideoUsage } from "../usage";
import {
	VideoInUseError,
	VideoNotFoundError,
	VideoStillUploadingError,
} from "./errors";
import { logVideoEvent } from "./log";
import type { MediaEnv } from "./video-store";

const LockedRow = z.object({
	status: z.enum(["uploading", "ready"]),
	r2_key: z.string(),
});

/**
 * Delete a ready video: object first, then the row (its links go with it). One transaction holds
 * the row lock, so a post cannot start using the video between the usage check and the delete. A
 * missing object counts as deleted; if the R2 delete or the commit fails the row stays and a retry
 * finishes the job.
 */
export async function deleteVideo(input: {
	env: MediaEnv;
	workspaceId: string;
	videoId: string;
	requestId?: string;
}): Promise<void> {
	const id = z.uuid().safeParse(input.videoId);
	if (!id.success) throw new VideoNotFoundError();
	await withTransaction(async (tx) => {
		const found = await tx.query(
			`SELECT status, r2_key FROM video WHERE id = $1 AND workspace_id = $2 FOR UPDATE`,
			[id.data, input.workspaceId],
		);
		if (found.rows.length === 0) throw new VideoNotFoundError();
		const row = LockedRow.parse(found.rows[0]);
		if (row.status === "uploading") throw new VideoStillUploadingError();
		const counts = await countVideoUsage(
			input.workspaceId,
			[id.data],
			input.requestId,
		);
		const used = counts.get(id.data) ?? 0;
		if (used > 0) throw new VideoInUseError(used);
		await input.env.MEDIA.delete(row.r2_key);
		await tx.query(`DELETE FROM video WHERE id = $1 AND workspace_id = $2`, [
			id.data,
			input.workspaceId,
		]);
	});
	logVideoEvent("video_deleted", {
		workspaceId: input.workspaceId,
		videoId: id.data,
		requestId: input.requestId,
	});
}
