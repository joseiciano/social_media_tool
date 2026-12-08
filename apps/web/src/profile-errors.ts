import {
	DuplicateProfileNameError,
	InvalidProfileNameError,
	ProfileNotFoundError,
} from "@app/workspace";

type Mapped = { status: number; code: string; message: string };

function map(error: unknown): Mapped | null {
	if (error instanceof InvalidProfileNameError) {
		return { status: 400, code: error.code, message: error.message };
	}
	if (error instanceof DuplicateProfileNameError) {
		return { status: 409, code: error.code, message: error.message };
	}
	if (error instanceof ProfileNotFoundError) {
		return { status: 404, code: error.code, message: error.message };
	}
	return null;
}

/** The HTTP response for a profile domain error, or null for any other error. */
export function profileErrorResponse(error: unknown): Response | null {
	const mapped = map(error);
	if (!mapped) return null;
	return Response.json(
		{ error: { code: mapped.code, message: mapped.message } },
		{ status: mapped.status },
	);
}

/** Run a server function body; domain errors become the thrown Response. */
export async function withProfileErrors<T>(fn: () => Promise<T>): Promise<T> {
	try {
		return await fn();
	} catch (error) {
		const response = profileErrorResponse(error);
		if (response) throw response;
		throw error;
	}
}
