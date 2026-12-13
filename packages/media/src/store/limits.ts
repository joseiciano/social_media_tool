export const PART_SIZE_BYTES = 16 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;
export const MAX_WORKSPACE_STORAGE_BYTES = 10 * 1024 * 1024 * 1024;
export const MAX_VIDEO_NAME_LENGTH = 200;
export const VIDEO_EXTENSIONS = [".mp4", ".mov", ".webm"] as const;

export function partCountFor(sizeBytes: number): number {
	return Math.ceil(sizeBytes / PART_SIZE_BYTES);
}

/** The exact byte length part `partNumber` (from 1) must have, or null when the part does not exist. */
export function expectedPartSize(
	sizeBytes: number,
	partNumber: number,
): number | null {
	const count = partCountFor(sizeBytes);
	if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > count) {
		return null;
	}
	return partNumber < count
		? PART_SIZE_BYTES
		: sizeBytes - (count - 1) * PART_SIZE_BYTES;
}
