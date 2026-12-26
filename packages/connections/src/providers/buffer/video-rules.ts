import type { ProviderAdapter } from "../../contract/adapter";
import type { PlatformId, VideoRules } from "../../contract/types";

/** Buffer's own limits: mp4, mov, m4v, avi and webm up to 1 GB, no codec, duration or caption rule. Source: developers.buffer.com/guides/hosting-media.html (read 2026-12-04). */
export const BUFFER_CONTAINERS = ["mp4", "mov", "m4v", "avi", "webm"];
export const BUFFER_MAX_FILE_SIZE_BYTES = 1_000_000_000;

/**
 * An empty list means any. The result is the entries both lists allow; when nothing is shared the platform's
 * list is kept, so the check still names what the platform wants.
 */
function intersect(buffer: string[], platform: string[]): string[] {
	if (platform.length === 0) return buffer;
	if (buffer.length === 0) return platform;
	const allowed = new Set(buffer.map((entry) => entry.toLowerCase()));
	const shared = platform.filter((entry) => allowed.has(entry.toLowerCase()));
	return shared.length > 0 ? shared : platform;
}

/** The stricter of Buffer's limits and the platform's own. Pure. */
export function joinVideoRules(platform: VideoRules): VideoRules {
	return {
		containers: intersect(BUFFER_CONTAINERS, platform.containers),
		codecs: intersect([], platform.codecs),
		minDurationSeconds: platform.minDurationSeconds,
		maxDurationSeconds: platform.maxDurationSeconds,
		maxFileSizeBytes: Math.min(
			platform.maxFileSizeBytes,
			BUFFER_MAX_FILE_SIZE_BYTES,
		),
		aspectRatios: platform.aspectRatios,
		sizeRange: platform.sizeRange,
		captionMaxLength: platform.captionMaxLength,
	};
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function countGraphemes(text: string): number {
	let count = 0;
	for (const _segment of graphemes.segment(text)) count += 1;
	return count;
}

/** The platform adapter's own count when it has one, else graphemes. */
export function countBufferCaption(
	direct: ProviderAdapter | undefined,
	platform: PlatformId,
	text: string,
): number {
	return direct?.countCaption
		? direct.countCaption(platform, text)
		: countGraphemes(text);
}
