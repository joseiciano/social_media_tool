export type UnreadableVideoReason =
	| "not_a_video"
	| "no_video_track"
	| "no_duration"
	| "fragmented"
	| "unsupported_container"
	| "header_too_large";

export class UnreadableVideoError extends Error {
	readonly reason: UnreadableVideoReason;

	constructor(reason: UnreadableVideoReason, detail?: string) {
		super(detail ? `${reason}: ${detail}` : reason);
		this.name = "UnreadableVideoError";
		this.reason = reason;
	}
}
