type PostLogFields = {
	workspaceId: string;
	postId: string;
	channelId: string;
	platform: string;
	version: number;
	jobId?: string;
	requestId?: string;
	/** `post_links_released`: how many links the release deleted. */
	count?: number;
	/** `post_failed`: the end kind. */
	errorKind?: string;
	/** `post_late`: milliseconds between `scheduled_at` and the start. */
	delayMs?: number;
	/** `post_retried`: attempts so far. */
	attempts?: number;
	/** `post_stuck`: the status of the publish instance. */
	jobStatus?: string;
};

/**
 * One structured line per post event. Fields are ids, the platform name and a count only:
 * never the caption, the options, a token or a vendor body.
 */
export function logPostEvent(
	msg:
		| "post_claimed"
		| "post_published"
		| "post_links_released"
		| "post_scheduled"
		| "post_checked_failed"
		| "post_failed"
		| "post_late"
		| "post_stuck"
		| "post_cancelled"
		| "post_job_cancel_failed"
		| "post_rescheduled"
		| "post_retried",
	fields: PostLogFields,
): void {
	console.log(JSON.stringify({ level: "info", msg, ...fields }));
}
