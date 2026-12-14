import { errorBodyMessage } from "../media/error-body";

export const SCHEDULE_FAILED_MESSAGE =
	"The posts could not be scheduled. Check your connection and try again.";

/** The sentence for a refused or failed submit: the server's own sentence from the error body, or a generic one. */
export async function scheduleFailureMessage(error: unknown): Promise<string> {
	try {
		if (error instanceof Response) {
			return errorBodyMessage(await error.json()) ?? SCHEDULE_FAILED_MESSAGE;
		}
		if (error instanceof Error) {
			return (
				errorBodyMessage(JSON.parse(error.message)) ?? SCHEDULE_FAILED_MESSAGE
			);
		}
	} catch {
		return SCHEDULE_FAILED_MESSAGE;
	}
	return SCHEDULE_FAILED_MESSAGE;
}
