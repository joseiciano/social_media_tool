import { AccountDeletionError } from "@app/workspace";

/** HTTP status per typed code. The UI maps the code, not the message. */
const STATUS: Record<AccountDeletionError["code"], number> = {
	INVALID_DELETION_REQUEST: 400,
	PASSWORD_INCORRECT: 400,
	EMAIL_MISMATCH: 400,
	DELETION_START_FAILED: 503,
};

/** The HTTP response for an account deletion error, or null for any other error. */
export function accountDeletionErrorResponse(error: unknown): Response | null {
	if (!(error instanceof AccountDeletionError)) return null;
	return Response.json(
		{ error: { code: error.code, message: error.message } },
		{ status: STATUS[error.code] },
	);
}

/** Run a server function body; account deletion errors become the thrown Response. */
export async function withAccountDeletionErrors<T>(
	fn: () => Promise<T>,
): Promise<T> {
	try {
		return await fn();
	} catch (error) {
		const response = accountDeletionErrorResponse(error);
		if (response) throw response;
		throw error;
	}
}
