import { providerDisplayName } from "@app/connections/result-codes";
import type { PostStatus } from "@app/scheduler";
import type { PostDetails } from "../../server/posts";
import { whenOf } from "../composer/composer-model";
import { formatDateTime } from "./queue-model";

export const PUBLISHING_LINE =
	"This post is already publishing. It cannot be cancelled.";
export const CONFIRM_LINE = "Cancel this post? It will not be published.";
export const CANCELLED_LINE = "Post cancelled. It will not be published.";
export const CANCEL_FAILED_LINE =
	"The post could not be cancelled. Check your connection and try again.";
export const RESCHEDULE_FAILED_LINE =
	"The post could not be moved. Check your connection and try again.";

export type ActionMode =
	| "idle"
	| "confirm-cancel"
	| "reschedule"
	| "confirm-retry";

export const RETRY_FAILED_LINE =
	"The post could not be retried. Check your connection and try again.";
export const RETRY_STARTED_LINE = "Retry started. The post is publishing.";
export const VIDEO_GONE_LINE = "The video is no longer in the library.";
export const VIDEO_GONE_HINT = "Make a new post to publish this video again.";

/** The sentence that asks the user to check the platform before a retry of a post with an unknown result. */
export const unknownConfirmLine = (platformName: string) =>
	`We do not know if this post was published. Check ${platformName} before you retry.`;

export type RetryState =
	| { kind: "none" }
	| { kind: "ready" }
	| { kind: "confirm"; sentence: string }
	| { kind: "blocked"; reason: string; hint?: string; reconnect: boolean };

/**
 * What the dialog offers for "Retry now". A sign-in that needs renewing or a deleted video blocks it with the reason;
 * `unknown_outcome` and `stopped` ask first. The server enforces the same rules.
 */
export function retryStateOf(post: PostDetails): RetryState {
	if (post.status !== "failed") return { kind: "none" };
	const platform = providerDisplayName(post.account.platform);
	if (post.account.signIn === "reconnect_needed") {
		return {
			kind: "blocked",
			reason: `Reconnect ${platform} (${post.account.handle}) first.`,
			reconnect: true,
		};
	}
	if (post.videoDeleted || post.errorKind === "video_missing") {
		return {
			kind: "blocked",
			reason: VIDEO_GONE_LINE,
			hint: VIDEO_GONE_HINT,
			reconnect: false,
		};
	}
	if (post.errorKind === "unknown_outcome" || post.errorKind === "stopped") {
		return { kind: "confirm", sentence: unknownConfirmLine(platform) };
	}
	return { kind: "ready" };
}

/** What the dialog offers for a post: both buttons on a scheduled post, the refusal line on a publishing one. */
export function actionsOf(status: PostStatus): "buttons" | "publishing" | null {
	if (status === "scheduled") return "buttons";
	if (status === "publishing") return "publishing";
	return null;
}

export function movedLine(iso: string): string {
	return `Post moved to ${formatDateTime(iso)}.`;
}

/** The date and time fields start at the post's own time in the browser's zone. */
export function startingWhen(scheduledAt: string) {
	return whenOf(new Date(scheduledAt));
}
