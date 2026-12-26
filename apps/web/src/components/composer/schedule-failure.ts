import { errorBodyMessage } from "../media/error-body";

export const SCHEDULE_FAILED_MESSAGE =
	"The posts could not be scheduled. Check your connection and try again.";

/** The sentence for a refused or failed submit or post action: the server's own sentence from the error body, or `fallback`. */
export async function scheduleFailureMessage(
	error: unknown,
	fallback: string = SCHEDULE_FAILED_MESSAGE,
): Promise<string> {
	try {
		if (error instanceof Response) {
			return errorBodyMessage(await error.json()) ?? fallback;
		}
		if (error instanceof Error) {
			return errorBodyMessage(JSON.parse(error.message)) ?? fallback;
		}
	} catch {
		return fallback;
	}
	return fallback;
}
