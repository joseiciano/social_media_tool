/** The author URN of a member: the one place that turns the userinfo `sub` into LinkedIn's person URN. */
export function authorUrn(sub: string): string {
	return `urn:li:person:${sub}`;
}
