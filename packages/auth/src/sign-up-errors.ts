import { RATE_LIMITED_MESSAGE } from "./rate-limit";
import { SIGN_UP_BLOCKED_CODE, SIGN_UP_BLOCKED_MESSAGE } from "./sign-up-block";

export const ALREADY_REGISTERED_MESSAGE =
	"This email is already registered. Sign in instead.";

const INVALID_EMAIL_MESSAGE = "Enter a valid email address.";

const MESSAGES: Record<string, string> = {
	USER_ALREADY_EXISTS: ALREADY_REGISTERED_MESSAGE,
	USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: ALREADY_REGISTERED_MESSAGE,
	INVALID_EMAIL: INVALID_EMAIL_MESSAGE,
	[SIGN_UP_BLOCKED_CODE]: SIGN_UP_BLOCKED_MESSAGE,
	PASSWORD_TOO_SHORT: "Password must be at least 12 characters.",
	PASSWORD_TOO_LONG: "Password must be at most 128 characters.",
};

/** Map a Better Auth sign-up error code to the text shown on the form. */
export function describeSignUpError(error: {
	code?: string | undefined;
	message?: string | undefined;
	status?: number | undefined;
}): string {
	const { code, message, status } = error;
	if (status === 429) return RATE_LIMITED_MESSAGE;
	if (code === "VALIDATION_ERROR" && message?.includes("body.email")) {
		return INVALID_EMAIL_MESSAGE;
	}
	return (
		(code ? MESSAGES[code] : undefined) ??
		"Could not create the account. Try again."
	);
}
