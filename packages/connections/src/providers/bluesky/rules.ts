import type { VideoRules } from "../../contract/types";

/** Bluesky's video limits: mp4 of any codec, 1 to 180 seconds, 300 MB, no aspect or size rule. */
export const BLUESKY_VIDEO_RULES: VideoRules = {
	containers: ["mp4"],
	codecs: [],
	minDurationSeconds: 1,
	maxDurationSeconds: 180,
	maxFileSizeBytes: 300_000_000,
	aspectRatios: [],
	sizeRange: null,
	captionMaxLength: 300,
};
