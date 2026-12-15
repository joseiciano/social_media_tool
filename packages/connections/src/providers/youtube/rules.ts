import type { VideoRules } from "../../contract/types";

export const YOUTUBE_CAPTION_MAX_LENGTH = 5000;

/** YouTube's upload limits: mp4, mov or webm of any codec, 1 second to 12 hours, 256 GB, no aspect or size rule. */
export const YOUTUBE_VIDEO_RULES: VideoRules = {
	containers: ["mp4", "mov", "webm"],
	codecs: [],
	minDurationSeconds: 1,
	maxDurationSeconds: 43_200,
	maxFileSizeBytes: 274_877_906_944,
	aspectRatios: [],
	sizeRange: null,
	captionMaxLength: YOUTUBE_CAPTION_MAX_LENGTH,
};

/** YouTube counts the description in UTF-8 bytes, not characters. */
export function countYoutubeCaption(text: string): number {
	return new TextEncoder().encode(text).byteLength;
}
