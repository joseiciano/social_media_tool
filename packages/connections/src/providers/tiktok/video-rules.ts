import type { VideoRules } from "../../contract/types";

export const TIKTOK_CAPTION_MAX_LENGTH = 2200;

/**
 * TikTok's video limits: mp4, mov or webm, h264, h265, vp8 or vp9, 3 seconds to 10 minutes, 4 GB, each side 360 to 4096 px.
 * The 23 to 60 fps rule has no field here; TikTok's `frame_rate_check_failed` is mapped at publish.
 */
export const TIKTOK_VIDEO_RULES: VideoRules = {
	containers: ["mp4", "mov", "webm"],
	codecs: ["h264", "h265", "vp8", "vp9"],
	minDurationSeconds: 3,
	maxDurationSeconds: 600,
	maxFileSizeBytes: 4_000_000_000,
	aspectRatios: [],
	sizeRange: { minWidth: 360, maxWidth: 4096, minHeight: 360, maxHeight: 4096 },
	captionMaxLength: TIKTOK_CAPTION_MAX_LENGTH,
};
