import { RATE_LIMITED_MESSAGE } from "./rate-limit";
import { RETRY_LATER_MESSAGE } from "./sign-in-errors";

export const RESET_UNAVAILABLE_MESSAGE = "Password reset is not available.";
export const INVALID_RESET_LINK_MESSAGE =
	"This reset link is invalid or has expired. Request a new one.";

const MESSAGES: Record<string, string> = {
	RESET_PASSWORD_DISABLED: RESET_UNAVAILABLE_MESSAGE,
	INVALID_TOKEN: INVALID_RESET_LINK_MESSAGE,
	PASSWORD_TOO_SHORT: "Password must be at least 12 characters.",
	PASSWORD_TOO_LONG: "Password must be at most 128 characters.",
};

/** Map a Better Auth reset-request or reset error to the text shown on the page. */
export function describeResetError(error: {
	code?: string | undefined;
	status?: number | undefined;
}): string {
	if (error.status === 429) return RATE_LIMITED_MESSAGE;
	return (error.code ? MESSAGES[error.code] : undefined) ?? RETRY_LATER_MESSAGE;
}
