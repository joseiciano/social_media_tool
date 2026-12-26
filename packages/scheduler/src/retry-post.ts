import {
	ChannelNotFoundError,
	getChannel,
	providerDisplayName,
} from "@app/connections";
import { rescheduleJob } from "@app/jobs";
import { getVideo, VideoNotFoundError } from "@app/media";
import { z } from "zod";
import { checkPost } from "./checks";
import { PostChangedError, RetryRefusedError } from "./errors";
import { logPostEvent } from "./log";
import { getPost, requeueFailedPost, restoreFailedPost } from "./post-store";
import { PUBLISH_POST_JOB_TYPE, publishPostJobId } from "./publish-job";

const RetryPostInput = z.object({
	workspaceId: z.uuid(),
	postId: z.uuid(),
	confirmUnknown: z.boolean().optional(),
});

export const VIDEO_GONE_MESSAGE = "The video is no longer in the library.";
export const reconnectFirstMessage = (platformName: string, handle: string) =>
	`Reconnect ${platformName} (${handle}) first.`;
export const confirmationMessage = (platformName: string) =>
	`We do not know if this post was published. Check ${platformName} before you retry.`;

/**
 * Publish a `failed` post again, once. Refuses (and changes nothing) when the account's sign-in needs renewing,
 * when the video is gone, when the end kind is `unknown_outcome` or `stopped` and `confirmUnknown` is not true,
 * or when `checkPost` finds a problem. Then, through `rescheduleJob`: a guarded update to `scheduled` at now with
 * `version` + 1 and the error fields cleared, and a job with no `runAt`; a failed start puts the failure back.
 * `attempts` and `idempotency_key` do not change. Needs a database scope; the workspace id comes from the session.
 * Throws `PostChangedError` for a post that is not `failed`, is another workspace's, or changed meanwhile, and
 * `RetryRefusedError` for the refusals above.
 */
export async function retryPost(
	input: z.input<typeof RetryPostInput>,
	options: { env: Env; requestId?: string; now?: () => Date },
): Promise<void> {
	const parsed = RetryPostInput.safeParse(input);
	if (!parsed.success) throw new PostChangedError();
	const { workspaceId, postId } = parsed.data;
	const post = await getPost(workspaceId, postId);
	if (post?.status !== "failed") throw new PostChangedError();

	let channel: Awaited<ReturnType<typeof getChannel>>;
	try {
		channel = await getChannel(workspaceId, post.channelId);
	} catch (error) {
		if (error instanceof ChannelNotFoundError) throw new PostChangedError();
		throw error;
	}
	const name = providerDisplayName(channel.platform);
	if (channel.status !== "active") {
		throw new RetryRefusedError(
			"reconnect_needed",
			reconnectFirstMessage(name, channel.handle),
		);
	}
	const videoId = post.videoId;
	if (videoId === null) {
		throw new RetryRefusedError("video_missing", VIDEO_GONE_MESSAGE);
	}
	try {
		const video = await getVideo(workspaceId, videoId);
		if (video.status !== "ready") {
			throw new RetryRefusedError("video_missing", VIDEO_GONE_MESSAGE);
		}
	} catch (error) {
		if (error instanceof VideoNotFoundError) {
			throw new RetryRefusedError("video_missing", VIDEO_GONE_MESSAGE);
		}
		throw error;
	}
	if (
		(post.errorKind === "unknown_outcome" || post.errorKind === "stopped") &&
		parsed.data.confirmUnknown !== true
	) {
		throw new RetryRefusedError(
			"confirmation_required",
			confirmationMessage(name),
		);
	}
	const check = await checkPost({
		env: options.env,
		workspaceId,
		channelId: post.channelId,
		videoId,
		caption: post.caption,
		options: post.options,
	});
	if (!check.ok) {
		throw new RetryRefusedError(
			"check_failed",
			check.problems.map((problem) => problem.message).join(" "),
		);
	}

	const version = post.version + 1;
	const scheduledAt = (options.now ?? (() => new Date()))();
	await rescheduleJob({
		type: PUBLISH_POST_JOB_TYPE,
		baseId: `publish-${postId}`,
		version,
		payload: { workspaceId, postId, version },
		writeRow: async () => {
			await requeueFailedPost({
				workspaceId,
				postId,
				version: post.version,
				scheduledAt,
			});
		},
		undoRow: () =>
			restoreFailedPost({
				workspaceId,
				postId,
				newVersion: version,
				version: post.version,
				scheduledAt: post.scheduledAt,
				errorKind: post.errorKind,
				errorMessage: post.errorMessage,
			}),
	});
	logPostEvent("post_retried", {
		workspaceId,
		postId,
		channelId: post.channelId,
		platform: channel.platform,
		version,
		attempts: post.attempts,
		jobId: publishPostJobId(postId, version),
		...(options.requestId ? { requestId: options.requestId } : {}),
	});
}
