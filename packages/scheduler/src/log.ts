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
		| "post_checked_failed",
	fields: PostLogFields,
): void {
	console.log(JSON.stringify({ level: "info", msg, ...fields }));
}
