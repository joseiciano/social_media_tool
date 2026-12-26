import { errorBodyMessage } from "./error-body";

export const DELETE_FAILED_MESSAGE =
	"The video could not be deleted. Try again.";

/** The sentence for a failed delete: the server's own sentence from the error body, or a generic one. */
export async function deleteFailureMessage(error: unknown): Promise<string> {
	try {
		if (error instanceof Response) {
			return errorBodyMessage(await error.json()) ?? DELETE_FAILED_MESSAGE;
		}
		if (error instanceof Error) {
			return (
				errorBodyMessage(JSON.parse(error.message)) ?? DELETE_FAILED_MESSAGE
			);
		}
	} catch {
		return DELETE_FAILED_MESSAGE;
	}
	return DELETE_FAILED_MESSAGE;
}
