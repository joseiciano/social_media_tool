import {
	PostChangedError,
	PostNotCancellableError,
	RescheduleTimeError,
	RetryRefusedError,
} from "@app/scheduler";

/** The HTTP answer for a cancel, reschedule or retry refusal, or null for any other error. */
export function postActionErrorResponse(error: unknown): Response | null {
	if (
		error instanceof PostNotCancellableError ||
		error instanceof PostChangedError
	) {
		return Response.json(
			{ error: { code: error.code, message: error.message } },
			{ status: 409 },
		);
	}
	if (error instanceof RetryRefusedError) {
		return Response.json(
			{ error: { code: error.code.toUpperCase(), message: error.message } },
			{ status: error.code === "check_failed" ? 422 : 409 },
		);
	}
	if (error instanceof RescheduleTimeError) {
		return Response.json(
			{ error: { code: error.code.toUpperCase(), message: error.message } },
			{ status: 400 },
		);
	}
	return null;
}

/** Runs `action`; a refusal becomes the thrown `Response` the client reads, any other error is rethrown. */
export async function withPostActionErrors<T>(
	action: () => Promise<T>,
): Promise<T> {
	try {
		return await action();
	} catch (error) {
		throw postActionErrorResponse(error) ?? error;
	}
}
