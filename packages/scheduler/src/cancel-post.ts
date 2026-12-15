import { cancelScheduledJob } from "@app/jobs";
import { z } from "zod";
import { PostChangedError, PostNotCancellableError } from "./errors";
import { logPostEvent } from "./log";
import { cancelPostRow, getPost, platformOfPost } from "./post-store";
import { PUBLISH_POST_JOB_TYPE, publishPostJobId } from "./publish-job";

const CancelPostInput = z.object({ workspaceId: z.uuid(), postId: z.uuid() });

/**
 * Cancel a `scheduled` post so it never goes out: the guarded row update first, then the job is terminated
 * (a failed terminate is logged and ignored: the old job exits at `isCurrent` anyway). Needs a database scope;
 * the workspace id comes from the session.
 * Throws `PostNotCancellableError` for a `publishing` post and `PostChangedError` for any other post that is not
 * `scheduled`, is another workspace's, or changed while this ran (two cancels, or a cancel racing the claim, have one winner).
 */
export async function cancelPost(
	input: z.input<typeof CancelPostInput>,
	options: { requestId?: string } = {},
): Promise<void> {
	const parsed = CancelPostInput.safeParse(input);
	if (!parsed.success) throw new PostChangedError();
	const { workspaceId, postId } = parsed.data;
	const post = await getPost(workspaceId, postId);
	if (!post) throw new PostChangedError();
	if (post.status === "publishing") throw new PostNotCancellableError();
	if (post.status !== "scheduled") throw new PostChangedError();
	await cancelScheduledJob({
		type: PUBLISH_POST_JOB_TYPE,
		id: publishPostJobId(postId, post.version),
		updateRow: async () => {
			await cancelPostRow({ workspaceId, postId, version: post.version });
		},
	});
	logPostEvent("post_cancelled", {
		workspaceId,
		postId,
		channelId: post.channelId,
		platform: (await platformOfPost(workspaceId, post.channelId)) ?? "unknown",
		version: post.version,
		jobId: publishPostJobId(postId, post.version),
		...(options.requestId ? { requestId: options.requestId } : {}),
	});
}
