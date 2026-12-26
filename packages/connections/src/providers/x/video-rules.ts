import type { VideoRules } from "../../contract/types";

export const X_CAPTION_MAX_LENGTH = 280;

/** X's video limits: mp4 with h264, 0.5 seconds to 20 minutes, 512 MB, any aspect ratio and size. */
export const X_VIDEO_RULES: VideoRules = {
	containers: ["mp4"],
	codecs: ["h264"],
	minDurationSeconds: 0.5,
	maxDurationSeconds: 1200,
	maxFileSizeBytes: 512_000_000,
	aspectRatios: [],
	sizeRange: null,
	captionMaxLength: X_CAPTION_MAX_LENGTH,
};
