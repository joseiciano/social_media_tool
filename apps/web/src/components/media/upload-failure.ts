import { errorBodyMessage } from "./error-body";
import { UPLOAD_FAILED_MESSAGE } from "./file-check";
import { UploadFailedError } from "./upload-video";

/** The sentence for a failed upload: the server's own sentence from the error body, or a generic one. */
export async function uploadFailureMessage(error: unknown): Promise<string> {
	if (error instanceof UploadFailedError) return error.message;
	try {
		if (error instanceof Response) {
			return errorBodyMessage(await error.json()) ?? UPLOAD_FAILED_MESSAGE;
		}
		if (error instanceof Error) {
			return (
				errorBodyMessage(JSON.parse(error.message)) ?? UPLOAD_FAILED_MESSAGE
			);
		}
	} catch {
		return UPLOAD_FAILED_MESSAGE;
	}
	return UPLOAD_FAILED_MESSAGE;
}
