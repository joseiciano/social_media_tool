export type VideoLogEvent =
	| "video_upload_started"
	| "video_part_failed"
	| "video_ready"
	| "video_rejected"
	| "video_upload_cancelled"
	| "video_cleanup"
	| "video_cleanup_failed"
	| "video_deleted"
	| "video_usage_source_failed";

/** One structured line. Fields are ids and reason classes only: never an upload id, storage key or bytes. */
export function logVideoEvent(
	msg: VideoLogEvent,
	fields: {
		workspaceId: string;
		videoId?: string;
		requestId?: string | undefined;
		reason?: string;
		source?: string;
	},
): void {
	console.log(JSON.stringify({ level: "info", msg, ...fields }));
}
