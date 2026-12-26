import {
	InvalidUploadError,
	StorageFullError,
	UnreadableVideoError,
	type UnreadableVideoReason,
	UnsupportedVideoTypeError,
	UploadIncompleteError,
	UploadPartSizeError,
	VideoInUseError,
	VideoNotFoundError,
	VideoNotUploadingError,
	VideoStillUploadingError,
	VideoTooLargeError,
	WorkspaceDeletingError,
} from "@app/media";
import { profileErrorResponse } from "./profile-errors";

type Mapped = { status: number; code: string; message: string };

const UNREADABLE_MESSAGES: Record<UnreadableVideoReason, string> = {
	not_a_video: "This file is not a video the tool can read.",
	no_video_track: "This file has no video track.",
	no_duration:
		"The tool cannot read the length of this video. Export it again as a normal MP4, MOV or WebM.",
	fragmented: "This is a fragmented MP4. Export it again as a normal MP4.",
	unsupported_container: "Only MP4, MOV and WebM files are supported.",
	header_too_large:
		"This file's header is too large to read. Export it again as a normal MP4, MOV or WebM.",
};

function map(error: unknown): Mapped | null {
	if (error instanceof UnreadableVideoError) {
		return {
			status: 422,
			code: `UNREADABLE_VIDEO_${error.reason.toUpperCase()}`,
			message: UNREADABLE_MESSAGES[error.reason],
		};
	}
	if (error instanceof VideoNotFoundError) {
		return { status: 404, code: error.code, message: error.message };
	}
	if (
		error instanceof UnsupportedVideoTypeError ||
		error instanceof InvalidUploadError ||
		error instanceof UploadPartSizeError ||
		error instanceof UploadIncompleteError
	) {
		return { status: 400, code: error.code, message: error.message };
	}
	if (error instanceof VideoTooLargeError) {
		return { status: 413, code: error.code, message: error.message };
	}
	if (
		error instanceof StorageFullError ||
		error instanceof VideoNotUploadingError ||
		error instanceof VideoInUseError ||
		error instanceof VideoStillUploadingError ||
		error instanceof WorkspaceDeletingError
	) {
		return { status: 409, code: error.code, message: error.message };
	}
	return null;
}

/** The HTTP response for a video upload domain error (or a profile error), or null for any other error. */
export function mediaErrorResponse(error: unknown): Response | null {
	const mapped = map(error);
	if (!mapped) return profileErrorResponse(error);
	return Response.json(
		{ error: { code: mapped.code, message: mapped.message } },
		{ status: mapped.status },
	);
}

/** Run a server function body; domain errors become the thrown Response. */
export async function withMediaErrors<T>(fn: () => Promise<T>): Promise<T> {
	try {
		return await fn();
	} catch (error) {
		const response = mediaErrorResponse(error);
		if (response) throw response;
		throw error;
	}
}
