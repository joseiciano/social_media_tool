import { PermanentError } from "@app/connections";

export class VideoRangeError extends PermanentError {
	constructor(message: string) {
		super({
			message,
			userMessage: "The video could not be read for this upload.",
		});
		this.name = "VideoRangeError";
	}
}

export class VideoGoneError extends PermanentError {
	constructor() {
		super({
			message: "The video object is missing from storage.",
			userMessage: "The video is no longer in the library.",
		});
		this.name = "VideoGoneError";
	}
}
