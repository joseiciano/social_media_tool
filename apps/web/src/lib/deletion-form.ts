import { z } from "zod";

export const PASSWORD_INCORRECT_MESSAGE = "Password is incorrect.";
export const DELETION_START_FAILED_MESSAGE =
	"Account deletion could not start. Try again.";
export const SUMMARY_FAILED_MESSAGE =
	"Could not load what will be deleted. Try again.";

/** The delete button needs the session email typed exactly (no trimming, case sensitive) and a password. */
export function canSubmitDeletion(
	typedEmail: string,
	sessionEmail: string,
	password: string,
): boolean {
	return (
		typedEmail.length > 0 && typedEmail === sessionEmail && password.length > 0
	);
}

const ErrorBody = z.object({ error: z.object({ code: z.string() }) });

async function errorCode(error: unknown): Promise<string | null> {
	try {
		const raw =
			error instanceof Response
				? await error.json()
				: error instanceof Error
					? JSON.parse(error.message)
					: null;
		const parsed = ErrorBody.safeParse(raw);
		return parsed.success ? parsed.data.error.code : null;
	} catch {
		return null;
	}
}

/** The text for a failed `requestAccountDeletion` call. The UI maps the code, never the server text. */
export async function deletionFailureMessage(error: unknown): Promise<string> {
	return (await errorCode(error)) === "PASSWORD_INCORRECT"
		? PASSWORD_INCORRECT_MESSAGE
		: DELETION_START_FAILED_MESSAGE;
}

export const DELETION_REQUEST_TIMEOUT_MS = 30_000;

/** Rejects when `work` has not settled after `ms`, so a hung request cannot keep the dialog pending. */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error("Request timed out")), ms);
	});
	return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}
