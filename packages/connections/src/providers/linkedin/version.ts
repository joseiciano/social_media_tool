/** The `LinkedIn-Version` value (YYYYMM) every `/rest/` call sends. Move it forward before LinkedIn sunsets it; `version.test.ts` fails when it is more than 10 months old. */
export const LINKEDIN_VERSION = "202611";

/** Whole months from the version (YYYYMM) to `now`. */
export function versionAgeMonths(
	version: string,
	now: Date = new Date(),
): number {
	const year = Number(version.slice(0, 4));
	const month = Number(version.slice(4, 6));
	return (now.getUTCFullYear() - year) * 12 + (now.getUTCMonth() + 1 - month);
}

/** The three headers every LinkedIn `/rest/` call sends. */
export function restHeaders(accessToken: string): Record<string, string> {
	return {
		Authorization: `Bearer ${accessToken}`,
		"LinkedIn-Version": LINKEDIN_VERSION,
		"X-Restli-Protocol-Version": "2.0.0",
	};
}
