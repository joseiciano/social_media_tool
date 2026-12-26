import { z } from "zod";

export const PROFILE_CREATED_MESSAGE = (name: string) =>
	`Profile ${name} created.`;
const FAILED = "The profile could not be created. Try again.";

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

/** The text for a failed `createProfile` call. The UI maps the code, never the server text. */
export async function profileFailureMessage(error: unknown): Promise<string> {
	switch (await errorCode(error)) {
		case "INVALID_PROFILE_NAME":
			return "Enter a profile name of 1 to 40 characters.";
		case "DUPLICATE_PROFILE_NAME":
			return "A profile with this name already exists.";
		default:
			return FAILED;
	}
}
