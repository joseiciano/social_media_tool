import {
	ChannelNotFoundError,
	ChannelProfileNotFoundError,
	ChoiceNotFoundError,
	DuplicateChannelError,
	InvalidChannelCredentialError,
	InvalidChoiceSelectionError,
} from "@app/connections";

type Mapped = { status: number; code: string; message: string };

function map(error: unknown): Mapped | null {
	if (error instanceof ChoiceNotFoundError) {
		return { status: 404, code: error.code, message: error.message };
	}
	if (error instanceof InvalidChoiceSelectionError) {
		return { status: 400, code: error.code, message: error.message };
	}
	if (error instanceof DuplicateChannelError) {
		return { status: 409, code: error.code, message: error.message };
	}
	if (
		error instanceof ChannelNotFoundError ||
		error instanceof ChannelProfileNotFoundError ||
		error instanceof InvalidChannelCredentialError
	) {
		return { status: 404, code: error.code, message: error.message };
	}
	return null;
}

/** The HTTP response for an account choice or channel domain error, or null for any other error. */
export function choiceErrorResponse(error: unknown): Response | null {
	const mapped = map(error);
	if (!mapped) return null;
	return Response.json(
		{ error: { code: mapped.code, message: mapped.message } },
		{ status: mapped.status },
	);
}
