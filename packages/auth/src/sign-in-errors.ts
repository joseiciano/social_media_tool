import { RATE_LIMITED_MESSAGE } from "./rate-limit";

/** One message for a wrong email and a wrong password, so sign-in does not reveal which emails exist. */
export const SIGN_IN_FAILED_MESSAGE = "Incorrect email or password.";
export const RETRY_LATER_MESSAGE = "Something went wrong. Try again.";

/** Map a Better Auth sign-in error to the text shown on the form. */
export function describeSignInError(error: {
	status?: number | undefined;
}): string {
	if (error.status === 429) return RATE_LIMITED_MESSAGE;
	if (error.status === 401) return SIGN_IN_FAILED_MESSAGE;
	return RETRY_LATER_MESSAGE;
}
