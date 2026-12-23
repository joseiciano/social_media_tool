/** The secret keys of one provider. All set or all missing; a partial set is a configuration error. */
export type SecretGroup = {
	provider: string;
	keys: readonly string[];
};

/**
 * One entry per provider that needs secrets, for example `{ provider: "x", keys: ["X_CLIENT_ID", "X_CLIENT_SECRET"] }`.
 * Each key is also an optional entry in the Worker schema. `checkEnv` reads this list.
 */
export const providerSecretGroups: readonly SecretGroup[] = [
	{ provider: "bluesky", keys: ["BLUESKY_CLIENT_PRIVATE_JWK"] },
	{ provider: "youtube", keys: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET"] },
	{
		provider: "linkedin",
		keys: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
	},
	{ provider: "x", keys: ["X_CLIENT_ID", "X_CLIENT_SECRET"] },
	{ provider: "tiktok", keys: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"] },
	{ provider: "buffer", keys: ["BUFFER_CLIENT_ID", "BUFFER_CLIENT_SECRET"] },
];

function isSet(value: unknown): boolean {
	return typeof value === "string" && value.length > 0;
}

/** The missing keys of each group that is partly set. A group with no key set is not partial. */
export function partialGroupKeys(
	env: unknown,
	groups: readonly SecretGroup[],
): string[] {
	const record = (env ?? {}) as Record<string, unknown>;
	const missing: string[] = [];
	for (const group of groups) {
		const unset = group.keys.filter((key) => !isSet(record[key]));
		if (unset.length > 0 && unset.length < group.keys.length) {
			missing.push(...unset);
		}
	}
	return missing;
}
