import { getDb } from "@app/db";
import { z } from "zod";
import { logLinkEvent } from "./source/link-log";
import { logVideoEvent } from "./store/log";
import type { MediaEnv } from "./store/video-store";

export const ABANDONED_UPLOAD_MS = 24 * 60 * 60 * 1000;

const LinkRow = z.object({ id: z.uuid(), video_id: z.uuid() });
const UploadRow = z.object({
	id: z.uuid(),
	r2_key: z.string(),
	upload_id: z.string().nullable(),
});

function reasonClass(error: unknown): string {
	return error instanceof Error ? error.name : "unknown";
}

async function deleteExpiredLinks(
	workspaceId: string,
	now: Date,
): Promise<void> {
	const result = await getDb().query(
		`DELETE FROM video_public_link WHERE workspace_id = $1 AND expires_at <= $2 RETURNING id, video_id`,
		[workspaceId, now],
	);
	for (const raw of result.rows) {
		const row = LinkRow.parse(raw);
		logLinkEvent("video_link_expired", {
			workspaceId,
			videoId: row.video_id,
			linkId: row.id,
		});
	}
}

async function removeAbandonedUploads(
	env: MediaEnv,
	workspaceId: string,
	now: Date,
): Promise<void> {
	const cutoff = new Date(now.getTime() - ABANDONED_UPLOAD_MS);
	const found = await getDb().query(
		`SELECT id, r2_key, upload_id FROM video WHERE workspace_id = $1 AND status = 'uploading' AND created_at < $2`,
		[workspaceId, cutoff],
	);
	for (const raw of found.rows) {
		const parsed = UploadRow.safeParse(raw);
		if (!parsed.success) {
			logVideoEvent("video_cleanup_failed", {
				workspaceId,
				reason: "ZodError",
			});
			continue;
		}
		const row = parsed.data;
		try {
			const deleted = await getDb().query(
				`DELETE FROM video WHERE id = $1 AND workspace_id = $2 AND status = 'uploading' AND created_at < $3`,
				[row.id, workspaceId, cutoff],
			);
			if ((deleted.rowCount ?? 0) === 0) continue;
			if (row.upload_id !== null) {
				await env.MEDIA.resumeMultipartUpload(row.r2_key, row.upload_id)
					.abort()
					.catch(() => undefined);
			}
			logVideoEvent("video_cleanup", {
				workspaceId,
				videoId: row.id,
				reason: "abandoned_upload",
			});
		} catch (error) {
			logVideoEvent("video_cleanup_failed", {
				workspaceId,
				videoId: row.id,
				reason: reasonClass(error),
			});
		}
	}
}

/**
 * Lazy cleanup, run when a user of the workspace starts an upload or opens Media: delete expired
 * public links and abort and delete uploads still `uploading` after 24 hours. Idempotent, scoped to
 * one workspace, and never throws: a failing step is logged and the next one runs.
 */
export async function cleanupWorkspaceMedia(input: {
	env: MediaEnv;
	workspaceId: string;
	now?: () => Date;
}): Promise<void> {
	const now = (input.now ?? (() => new Date()))();
	try {
		await deleteExpiredLinks(input.workspaceId, now);
	} catch (error) {
		logVideoEvent("video_cleanup_failed", {
			workspaceId: input.workspaceId,
			reason: reasonClass(error),
		});
	}
	try {
		await removeAbandonedUploads(input.env, input.workspaceId, now);
	} catch (error) {
		logVideoEvent("video_cleanup_failed", {
			workspaceId: input.workspaceId,
			reason: reasonClass(error),
		});
	}
}
