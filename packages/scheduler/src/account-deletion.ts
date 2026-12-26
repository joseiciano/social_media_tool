import { env as workerEnv } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { cancelJob } from "@app/jobs";
import { z } from "zod";
import { logPostEvent } from "./log";
import { PUBLISH_POST_JOB_TYPE, publishPostJobId } from "./publish-job";

export const CANCEL_BATCH = 500;
const CANCEL_PARALLEL = 25;

const CountRow = z.object({ n: z.number() });
const CancelledRow = z.object({
	id: z.uuid(),
	version: z.number().int(),
	channel_id: z.uuid(),
	platform: z.string().nullable(),
});

/** The confirmation line for the `scheduler` entry. Counts `scheduled` posts only. No line for 0. Needs a DB scope. */
export async function summarizeScheduler(
	workspaceId: string,
): Promise<string[]> {
	const result = await getDb().query(
		`SELECT count(*)::int AS n FROM post WHERE workspace_id = $1 AND status = 'scheduled'`,
		[workspaceId],
	);
	const n = CountRow.parse(result.rows[0]).n;
	if (n === 0) return [];
	return [
		n === 1
			? "1 scheduled post is cancelled and never publishes."
			: `${n} scheduled posts are cancelled and never publish.`,
	];
}

/**
 * The `scheduler` cleanup: sets every `scheduled` post of the workspace to `cancelled` in guarded batches of up to
 * 500, then terminates each publish instance (a failed terminate is logged and ignored; the instance also stops at
 * `isCurrent`). A `publishing` post is left to finish. Safe to run again. Opens its own DB scope per batch and fails
 * only on a database error.
 */
export async function cleanupScheduler(
	workspaceId: string,
	deps: { env?: Pick<Env, "DATABASE_URL" | "DB_WS_PROXY"> } = {},
): Promise<void> {
	const env = deps.env ?? workerEnv;
	for (;;) {
		const cancelled = await withStepDb(
			{ connectionString: env.DATABASE_URL, wsProxy: env.DB_WS_PROXY },
			async () => {
				const result = await getDb().query(
					`UPDATE post SET status = 'cancelled', updated_at = now()
					WHERE workspace_id = $1 AND status = 'scheduled'
						AND id IN (SELECT id FROM post WHERE workspace_id = $1 AND status = 'scheduled' ORDER BY id LIMIT $2)
					RETURNING id, version, channel_id,
						(SELECT c.platform FROM channel c WHERE c.id = post.channel_id AND c.workspace_id = post.workspace_id) AS platform`,
					[workspaceId, CANCEL_BATCH],
				);
				return result.rows.map((row) => CancelledRow.parse(row));
			},
		);
		for (let i = 0; i < cancelled.length; i += CANCEL_PARALLEL) {
			await Promise.all(
				cancelled.slice(i, i + CANCEL_PARALLEL).map(async (row) => {
					const jobId = publishPostJobId(row.id, row.version);
					try {
						await cancelJob(PUBLISH_POST_JOB_TYPE, jobId);
					} catch {
						logPostEvent("post_job_cancel_failed", {
							workspaceId,
							postId: row.id,
							channelId: row.channel_id,
							platform: row.platform ?? "unknown",
							version: row.version,
							jobId,
						});
					}
					logPostEvent("post_cancelled", {
						workspaceId,
						postId: row.id,
						channelId: row.channel_id,
						platform: row.platform ?? "unknown",
						version: row.version,
						jobId,
					});
				}),
			);
		}
		if (cancelled.length === 0) return;
	}
}
