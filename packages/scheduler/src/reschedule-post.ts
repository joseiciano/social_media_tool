import { rescheduleJob } from "@app/jobs";
import { z } from "zod";
import { PostChangedError, RescheduleTimeError } from "./errors";
import { logPostEvent } from "./log";
import {
	getPost,
	moveScheduledPost,
	platformOfPost,
	restoreScheduledPost,
} from "./post-store";
import { PUBLISH_POST_JOB_TYPE, publishPostJobId } from "./publish-job";
import { MAX_LEAD_MS, MIN_LEAD_MS } from "./schedule-window";

const ReschedulePostInput = z.object({
	workspaceId: z.uuid(),
	postId: z.uuid(),
	scheduledAt: z.date(),
});

/**
 * Move a `scheduled` post to another time, with the time bounds of `schedulePosts`. The guarded update sets the
 * new time and `version` + 1, then a job for the new version starts; a failed start puts the old time and version
 * back. The old job exits at `isCurrent` when it wakes. A time equal to the old one is allowed.
 * Needs a database scope; the workspace id comes from the session. Throws `RescheduleTimeError` for a time outside
 * the bounds and `PostChangedError` for a post that is not `scheduled`, is another workspace's, or changed meanwhile.
 */
export async function reschedulePost(
	input: z.input<typeof ReschedulePostInput>,
	options: { requestId?: string; now?: () => Date } = {},
): Promise<void> {
	const parsed = ReschedulePostInput.safeParse(input);
	if (!parsed.success) throw new PostChangedError();
	const { workspaceId, postId, scheduledAt } = parsed.data;
	const now = (options.now ?? (() => new Date()))();
	const lead = scheduledAt.getTime() - now.getTime();
	if (lead < MIN_LEAD_MS) throw new RescheduleTimeError("time_too_soon");
	if (lead > MAX_LEAD_MS) throw new RescheduleTimeError("time_too_far");

	const post = await getPost(workspaceId, postId);
	if (post?.status !== "scheduled") throw new PostChangedError();
	const version = post.version + 1;
	await rescheduleJob({
		type: PUBLISH_POST_JOB_TYPE,
		baseId: `publish-${postId}`,
		version,
		payload: { workspaceId, postId, version },
		runAt: scheduledAt,
		writeRow: () =>
			moveScheduledPost({
				workspaceId,
				postId,
				version: post.version,
				scheduledAt,
			}),
		undoRow: () =>
			restoreScheduledPost({
				workspaceId,
				postId,
				newVersion: version,
				version: post.version,
				scheduledAt: post.scheduledAt,
			}),
	});
	logPostEvent("post_rescheduled", {
		workspaceId,
		postId,
		channelId: post.channelId,
		platform: (await platformOfPost(workspaceId, post.channelId)) ?? "unknown",
		version,
		jobId: publishPostJobId(postId, version),
		...(options.requestId ? { requestId: options.requestId } : {}),
	});
}
