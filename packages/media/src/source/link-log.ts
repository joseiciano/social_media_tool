export type LinkLogEvent =
	| "video_link_created"
	| "video_link_released"
	| "video_link_expired"
	| "video_link_refused";

export type LinkRefusalReason = "bad_mac" | "not_found" | "expired";

/** One structured line. Ids, counts and reason classes only: never a `mac`, a link URL, bytes or a storage key. */
export function logLinkEvent(
	msg: LinkLogEvent,
	fields: {
		workspaceId?: string;
		videoId?: string;
		linkId?: string;
		count?: number;
		reason?: LinkRefusalReason;
		requestId?: string | undefined;
		jobId?: string | undefined;
	},
): void {
	console.log(JSON.stringify({ level: "info", msg, ...fields }));
}
