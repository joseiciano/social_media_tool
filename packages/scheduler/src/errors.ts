/** A guarded status change found no row: the post changed, or belongs to another workspace. */
export class PostChangedError extends Error {
	readonly code = "POST_CHANGED";

	constructor() {
		super("This post changed. Reload the Queue.");
		this.name = "PostChangedError";
	}
}

/** A `publishing` post cannot be cancelled: the job already started. */
export class PostNotCancellableError extends Error {
	readonly code = "POST_NOT_CANCELLABLE";

	constructor() {
		super("This post is already publishing. It cannot be cancelled.");
		this.name = "PostNotCancellableError";
	}
}

/** The new time of `reschedulePost` is outside the bounds of `schedulePosts`. */
export class RescheduleTimeError extends Error {
	readonly code: "time_too_soon" | "time_too_far";

	constructor(code: "time_too_soon" | "time_too_far") {
		super(
			code === "time_too_soon"
				? "Choose a time at least a minute from now."
				: "Choose a time less than a year from now.",
		);
		this.name = "RescheduleTimeError";
		this.code = code;
	}
}

export const RETRY_REFUSAL_CODES = [
	"confirmation_required",
	"reconnect_needed",
	"video_missing",
	"check_failed",
] as const;
export type RetryRefusalCode = (typeof RETRY_REFUSAL_CODES)[number];

/** `retryPost` refused and changed nothing. The message is a sentence for the user. */
export class RetryRefusedError extends Error {
	readonly code: RetryRefusalCode;

	constructor(code: RetryRefusalCode, message: string) {
		super(message);
		this.name = "RetryRefusedError";
		this.code = code;
	}
}

export const SCHEDULE_REFUSAL_CODES = [
	"invalid_input",
	"no_targets",
	"too_many_targets",
	"duplicate_target",
	"time_too_soon",
	"time_too_far",
	"workspace_deleting",
	"profile_not_found",
	"video_not_found",
	"video_not_ready",
	"video_wrong_profile",
	"channel_not_found",
	"channel_wrong_profile",
	"provider_unavailable",
	"provider_not_configured",
	"checks_failed",
	"target_changed",
	"schedule_failed",
] as const;
export type ScheduleRefusalCode = (typeof SCHEDULE_REFUSAL_CODES)[number];

/** One target that did not get a post, with the checks that failed or the reason. */
export type FailedTarget = {
	channelId: string;
	code: string;
	problems?: { code: string; message: string; field?: string }[];
};

/** `schedulePosts` refused. `postIds` lists the posts already made (they stay); `failedTargets` names the targets that failed. */
export class ScheduleRefusedError extends Error {
	readonly code: ScheduleRefusalCode;
	readonly failedTargets: FailedTarget[];
	readonly postIds: string[];

	constructor(
		code: ScheduleRefusalCode,
		message: string,
		detail: { failedTargets?: FailedTarget[]; postIds?: string[] } = {},
	) {
		super(message);
		this.name = "ScheduleRefusedError";
		this.code = code;
		this.failedTargets = detail.failedTargets ?? [];
		this.postIds = detail.postIds ?? [];
	}
}

/** The insert found a post for this (`submission_id`, `channel_id`) already. */
export class DuplicatePostError extends Error {
	readonly code = "DUPLICATE_POST";

	constructor() {
		super("A post for this submission and account exists already.");
		this.name = "DuplicatePostError";
	}
}
