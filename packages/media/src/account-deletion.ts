import { env as workerEnv } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { z } from "zod";
import { logVideoEvent } from "./store/log";
import type { MediaEnv } from "./store/video-store";

const DELETE_BATCH = 1000;

const CountRow = z.object({ n: z.number() });
const UploadRow = z.object({ r2_key: z.string(), upload_id: z.string() });

/** The confirmation line for the `media` entry. No line when the workspace has no videos. Needs a DB scope. */
export async function summarizeMedia(workspaceId: string): Promise<string[]> {
	const result = await getDb().query(
		`SELECT count(*)::int AS n FROM video WHERE workspace_id = $1 AND status = 'ready'`,
		[workspaceId],
	);
	const n = CountRow.parse(result.rows[0]).n;
	if (n === 0) return [];
	return [
		n === 1
			? "1 video is deleted from storage."
			: `${n} videos are deleted from storage.`,
	];
}

/**
 * The `media` cleanup: aborts every unfinished multipart upload of the workspace, then lists R2 by the prefix
 * `<workspaceId>/` and deletes every object in batches of up to 1,000 keys, so objects with no row go too.
 * Safe to run again. Opens its own DB scope. Fails only on a database or R2 error.
 */
export async function cleanupMedia(
	workspaceId: string,
	deps: { env?: MediaEnv & Pick<Env, "DATABASE_URL" | "DB_WS_PROXY"> } = {},
): Promise<void> {
	const env = deps.env ?? workerEnv;
	const uploads = await withStepDb(
		{ connectionString: env.DATABASE_URL, wsProxy: env.DB_WS_PROXY },
		async () => {
			const result = await getDb().query(
				`SELECT r2_key, upload_id FROM video WHERE workspace_id = $1 AND status = 'uploading' AND upload_id IS NOT NULL`,
				[workspaceId],
			);
			return result.rows.map((row) => UploadRow.parse(row));
		},
	);
	for (const upload of uploads) {
		await env.MEDIA.resumeMultipartUpload(upload.r2_key, upload.upload_id)
			.abort()
			.catch(() => undefined);
	}

	let deleted = 0;
	let cursor: string | undefined;
	for (;;) {
		const page = await env.MEDIA.list({
			prefix: `${workspaceId}/`,
			limit: DELETE_BATCH,
			...(cursor ? { cursor } : {}),
		});
		const keys = page.objects.map((object) => object.key);
		if (keys.length > 0) {
			await env.MEDIA.delete(keys);
			deleted += keys.length;
		}
		if (!page.truncated) break;
		cursor = page.cursor;
	}
	logVideoEvent("video_storage_deleted", {
		workspaceId,
		objects: deleted,
		uploadsAborted: uploads.length,
	});
}
