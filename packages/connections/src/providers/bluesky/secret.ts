import { z } from "zod";

/** The DPoP key of the session: an EC private JWK. Never logged. */
export const DpopJwk = z.object({
	kty: z.string().min(1),
	crv: z.string().min(1).optional(),
	x: z.string().min(1).optional(),
	y: z.string().min(1).optional(),
	d: z.string().min(1).optional(),
	kid: z.string().min(1).optional(),
	alg: z.string().min(1).optional(),
	use: z.string().min(1).optional(),
});

/** How the session signed in to the authorization server: a public client, or a key by its `kid`. */
export const AuthMethod = z.discriminatedUnion("method", [
	z.object({ method: z.literal("none") }),
	z.object({ method: z.literal("private_key_jwt"), kid: z.string().min(1) }),
]);

/** The library's token set, with ISO date strings. */
const TokenSet = z.object({
	iss: z.string().min(1),
	sub: z.string().min(1),
	aud: z.string().min(1),
	scope: z.string(),
	refresh_token: z.string().min(1).optional(),
	access_token: z.string().min(1),
	token_type: z.literal("DPoP"),
	expires_at: z.iso.datetime().optional(),
});

/** What the adapter stores for one Bluesky sign-in. `serverUrl` comes from the DID document, never from the handle text. */
export const BlueskySecret = z.object({
	did: z.string().min(1),
	serverUrl: z.url(),
	dpopJwk: DpopJwk,
	authMethod: AuthMethod,
	tokenSet: TokenSet,
});
export type BlueskySecret = z.infer<typeof BlueskySecret>;
