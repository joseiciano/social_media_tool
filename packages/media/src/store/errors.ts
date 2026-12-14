import { MAX_VIDEO_BYTES } from "./limits";

/** No video with this id in the workspace (another workspace's id looks the same). */
export class VideoNotFoundError extends Error {
	readonly code = "VIDEO_NOT_FOUND";

	constructor() {
		super("Video not found");
		this.name = "VideoNotFoundError";
	}
}

export class UnsupportedVideoTypeError extends Error {
	readonly code = "UNSUPPORTED_VIDEO_TYPE";

	constructor() {
		super("Only MP4, MOV and WebM files are supported.");
		this.name = "UnsupportedVideoTypeError";
	}
}

export class VideoTooLargeError extends Error {
	readonly code = "VIDEO_TOO_LARGE";

	constructor() {
		super(
			`Videos can be up to ${Math.round(MAX_VIDEO_BYTES / 1_000_000_000)} GB.`,
		);
		this.name = "VideoTooLargeError";
	}
}

export class InvalidUploadError extends Error {
	readonly code = "INVALID_UPLOAD";

	constructor() {
		super("This upload is not valid. Choose the file again.");
		this.name = "InvalidUploadError";
	}
}

export class StorageFullError extends Error {
	readonly code = "STORAGE_FULL";

	constructor() {
		super("Your storage is full. Delete a video to make room.");
		this.name = "StorageFullError";
	}
}

/** The workspace is being deleted, so it takes no new upload work. */
export class WorkspaceDeletingError extends Error {
	readonly code = "WORKSPACE_DELETING";

	constructor() {
		super("This account is being deleted.");
		this.name = "WorkspaceDeletingError";
	}
}

/** The video is not `uploading` any more (it is ready), so parts and cancel are refused. */
export class VideoNotUploadingError extends Error {
	readonly code = "VIDEO_NOT_UPLOADING";

	constructor() {
		super("This video has already finished uploading.");
		this.name = "VideoNotUploadingError";
	}
}

export class UploadPartSizeError extends Error {
	readonly code = "UPLOAD_PART_SIZE";

	constructor() {
		super("The upload failed. Try again.");
		this.name = "UploadPartSizeError";
	}
}

/** The parts the browser listed do not make up the file that `beginUpload` declared. */
export class UploadIncompleteError extends Error {
	readonly code = "UPLOAD_INCOMPLETE";

	constructor() {
		super("The upload failed. Try again.");
		this.name = "UploadIncompleteError";
	}
}

/** Scheduled posts use the video, so it cannot be deleted. */
export class VideoInUseError extends Error {
	readonly code = "VIDEO_IN_USE";

	constructor(readonly postCount: number) {
		super("Scheduled posts use this video. Remove them first.");
		this.name = "VideoInUseError";
	}
}

/** The video is still uploading: cancel the upload instead of deleting it. */
export class VideoStillUploadingError extends Error {
	readonly code = "VIDEO_STILL_UPLOADING";

	constructor() {
		super("This video is still uploading. Cancel the upload instead.");
		this.name = "VideoStillUploadingError";
	}
}
