import type { VideoRules } from "../../contract/types";

export const LINKEDIN_CAPTION_MAX_LENGTH = 3000;

/** LinkedIn's video limits: mp4 of any codec, 3 seconds to 30 minutes, 500 MB, no aspect or size rule. The scheduler counts the caption in graphemes. */
export const LINKEDIN_VIDEO_RULES: VideoRules = {
	containers: ["mp4"],
	codecs: [],
	minDurationSeconds: 3,
	maxDurationSeconds: 1800,
	maxFileSizeBytes: 500_000_000,
	aspectRatios: [],
	sizeRange: null,
	captionMaxLength: LINKEDIN_CAPTION_MAX_LENGTH,
};
