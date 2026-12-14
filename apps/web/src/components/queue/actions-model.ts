import type { PostStatus } from "@app/scheduler";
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

export type ActionMode = "idle" | "confirm-cancel" | "reschedule";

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
