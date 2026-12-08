import { z } from "zod";

export const ALL_PROFILES = "all";

/**
 * The `profile` search parameter on every signed-in route: a profile id or "all".
 * Absent means "all". It has no schema default on purpose: a default would add `?profile=all` to every address.
 * Anything else is dropped; whether the id belongs to the workspace is checked on the server.
 */
export const ProfileSearch = z.object({
	profile: z
		.union([z.literal(ALL_PROFILES), z.uuid()])
		.optional()
		.catch(undefined),
});

/** Search value for a link: "all" is the default, so the address stays clean. */
export function profileSearch(profile: string): {
	profile: string | undefined;
} {
	return { profile: profile === ALL_PROFILES ? undefined : profile };
}
