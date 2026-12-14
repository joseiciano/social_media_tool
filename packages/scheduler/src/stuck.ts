import {
	ChannelNotFoundError,
	getChannel,
	providerDisplayName,
} from "@app/connections";
import { getDb } from "@app/db";
import { getJobStatus } from "@app/jobs";
import { releasePublicLinks } from "@app/media";
import { PostChangedError } from "./errors";
import { logPostEvent } from "./log";
import { stoppedMessage } from "./outcome";
import { markFailed } from "./post-store";
import { PUBLISH_POST_JOB_TYPE, publishPostJobId } from "./publish-job";

/** At most this many posts are checked in one call. */
export const MAX_STUCK_CHECKS = 20;

const DEAD_STATUSES = new Set([
	"errored",
	"terminated",
	"complete",
	"not_found",
]);

/**
 * Marks `publishing` posts whose publish instance is over as `failed` (`stopped`). Reading the
 * Queue or a post calls this; there is no timer. A post that is not `publishing` is not touched, and
 * the update is guarded, so a post that finished in between stays as it is.
 * Needs a DB scope. Returns the ids of the posts it marked.
 */
export async function markStuckPosts(
	workspaceId: string,
	postIds: string[],
): Promise<string[]> {
	const ids = [...new Set(postIds)].slice(0, MAX_STUCK_CHECKS);
	if (ids.length === 0) return [];
	const rows = await getDb().query<{
		id: string;
		channel_id: string;
		version: number;
		idempotency_key: string;
	}>(
		`SELECT id, channel_id, version, idempotency_key FROM post
		WHERE workspace_id = $1 AND id = ANY($2::uuid[]) AND status = 'publishing'
		ORDER BY id LIMIT ${MAX_STUCK_CHECKS}`,
		[workspaceId, ids],
	);
	const marked: string[] = [];
	for (const row of rows.rows) {
		const jobId = publishPostJobId(row.id, row.version);
		const { status } = await getJobStatus(PUBLISH_POST_JOB_TYPE, jobId);
		if (!DEAD_STATUSES.has(status)) continue;
		const channel = await getChannel(workspaceId, row.channel_id).catch(
			(error: unknown) => {
				if (error instanceof ChannelNotFoundError) return null;
				throw error;
			},
		);
		if (!channel) continue;
		const platformName = providerDisplayName(channel.platform);
		try {
			await markFailed({
				workspaceId,
				postId: row.id,
				version: row.version,
				errorKind: "stopped",
				errorMessage: stoppedMessage({ platformName, handle: channel.handle }),
			});
		} catch (error) {
			if (error instanceof PostChangedError) continue;
			throw error;
		}
		const ids = {
			workspaceId,
			postId: row.id,
			channelId: row.channel_id,
			platform: channel.platform,
			version: row.version,
			jobId,
		};
		logPostEvent("post_stuck", { ...ids, jobStatus: status });
		const count = await releasePublicLinks({
			workspaceId,
			linkOwner: row.idempotency_key,
			jobId,
		});
		logPostEvent("post_links_released", { ...ids, count });
		marked.push(row.id);
	}
	return marked;
}
