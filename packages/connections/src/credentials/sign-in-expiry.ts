export const EXPIRY_WARNING_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The time a sign-in ends for good, or null when it does not end. A provider that refreshes ends
 * with its refresh token (null for a refresh token that never ends); a provider that cannot
 * refresh ends with its access token.
 */
export function signInExpiresAt(input: {
	accessExpiresAt: Date | null;
	refreshExpiresAt: Date | null;
	canRefresh: boolean;
}): Date | null {
	if (input.refreshExpiresAt) return input.refreshExpiresAt;
	return input.canRefresh ? null : input.accessExpiresAt;
}

/** True when the sign-in ends within 7 days of `now` (or already ended). */
export function expiresWithinWarning(expiresAt: Date | null, now: Date) {
	return (
		expiresAt !== null &&
		expiresAt.getTime() - now.getTime() <= EXPIRY_WARNING_MS
	);
}
