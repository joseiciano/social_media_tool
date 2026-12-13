export const ACCEPT = "video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm";

export const UNSUPPORTED_TYPE_MESSAGE =
	"Only MP4, MOV and WebM files are supported.";
export const TOO_LARGE_MESSAGE = "Videos can be up to 1 GB.";
export const UPLOAD_FAILED_MESSAGE = "The upload failed. Try again.";

const EXTENSIONS = [".mp4", ".mov", ".webm"];
/** The same limit as the server (1 GiB); the server stays the authority. */
export const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;

/** The sentence for a file the server would refuse before any byte is sent, or null when it may go. */
export function checkFile(file: { name: string; size: number }): string | null {
	const name = file.name.trim().toLowerCase();
	if (!EXTENSIONS.some((extension) => name.endsWith(extension))) {
		return UNSUPPORTED_TYPE_MESSAGE;
	}
	if (file.size > MAX_VIDEO_BYTES) return TOO_LARGE_MESSAGE;
	return null;
}
