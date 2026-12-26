import type { VideoSource } from "@app/connections";
import { VideoRangeError } from "./errors";

/** A `VideoSource` without `publicUrl`; the public link comes with `openVideoSource`. */
export type VideoBytes = Omit<VideoSource, "publicUrl">;

export type ReadRange = { offset: number; length: number };

/**
 * The bytes a range covers in a file of `size` bytes, cut at the end of the file.
 * Throws `VideoRangeError` for an offset at or past the end, or a bad offset or length.
 */
export function resolveRange(
	size: number,
	range: ReadRange,
): { offset: number; length: number } {
	const { offset, length } = range;
	if (!Number.isSafeInteger(offset) || offset < 0) {
		throw new VideoRangeError(
			"The offset must be a whole number of 0 or more.",
		);
	}
	if (!Number.isSafeInteger(length) || length < 1) {
		throw new VideoRangeError(
			"The length must be a whole number of 1 or more.",
		);
	}
	if (offset >= size) {
		throw new VideoRangeError(
			`The offset ${offset} is at or past the end of the ${size} byte video.`,
		);
	}
	return { offset, length: Math.min(length, size - offset) };
}
