import {
	atprotoLoopbackClientMetadata,
	buildAtprotoLoopbackClientId,
} from "@atproto/oauth-client";
import { z } from "zod";

/** The scope the adapter asks for, in the client metadata and in the loopback client id. */
export const BLUESKY_SCOPE = "atproto transition:generic";

const METADATA_PATH = "/connect/bluesky/client-metadata.json";
const CALLBACK_PATH = "/connect/bluesky/callback";

const CLIENT_NAME = "Social Media Tool";

/** An ES256 private key as the operator stores it: an EC P-256 JWK with a `kid`. */
export const PrivateJwk = z.object({
	kty: z.literal("EC"),
	crv: z.literal("P-256"),
	x: z.string().min(1),
	y: z.string().min(1),
	d: z.string().min(1),
	kid: z.string().min(1),
});
export type PrivateJwk = z.infer<typeof PrivateJwk>;

/** The public half of a client key. Only these fields ever leave the Worker. */
export type PublicJwk = {
	kty: "EC";
	crv: "P-256";
	x: string;
	y: string;
	kid: string;
	alg: "ES256";
	use: "sig";
};

export type ClientMetadata = {
	client_id: string;
	client_name: string;
	client_uri: string;
	redirect_uris: [string, ...string[]];
	grant_types: string[];
	response_types: string[];
	scope: string;
	dpop_bound_access_tokens: true;
	application_type: "web" | "native";
	token_endpoint_auth_method: "private_key_jwt" | "none";
	token_endpoint_auth_signing_alg?: "ES256";
	jwks?: { keys: PublicJwk[] };
};

/** True for a local dev origin. The adapter then uses the AT Protocol loopback client (a public client with no keys). */
export function isLoopback(baseUrl: string): boolean {
	try {
		const url = new URL(baseUrl);
		return (
			url.protocol === "http:" &&
			(url.hostname === "localhost" || url.hostname === "127.0.0.1")
		);
	} catch {
		return false;
	}
}

function originOf(baseUrl: string): string {
	return new URL(baseUrl).origin;
}

/**
 * The redirect URI the callback route receives. A loopback client must use the IP literal, so
 * `localhost` becomes `127.0.0.1` (the browser must open the app on that address in local dev).
 */
export function redirectUriOf(baseUrl: string): string {
	const url = new URL(baseUrl);
	if (isLoopback(baseUrl)) url.hostname = "127.0.0.1";
	return `${url.origin}${CALLBACK_PATH}`;
}

/** The client id: the metadata URL, or the loopback client id with `redirect_uri` and `scope` parameters. */
export function clientIdOf(baseUrl: string): string {
	if (isLoopback(baseUrl)) {
		return buildAtprotoLoopbackClientId({
			scope: BLUESKY_SCOPE,
			redirect_uris: [redirectUriOf(baseUrl)],
		});
	}
	return `${originOf(baseUrl)}${METADATA_PATH}`;
}

/** Parses the secret `BLUESKY_CLIENT_PRIVATE_JWK`. Throws a plain Error that never holds the value. */
export function parsePrivateJwk(raw: string | undefined): PrivateJwk {
	let json: unknown;
	try {
		json = JSON.parse(raw ?? "");
	} catch {
		throw new Error("BLUESKY_CLIENT_PRIVATE_JWK is not valid JSON.");
	}
	const parsed = PrivateJwk.safeParse(json);
	if (!parsed.success) {
		throw new Error(
			"BLUESKY_CLIENT_PRIVATE_JWK must be an ES256 JWK (kty EC, crv P-256) with x, y, d and kid.",
		);
	}
	return parsed.data;
}

/** The public key of a private JWK. Copies an allow-list of fields, so no private field can slip through. */
export function publicJwkOf(privateJwk: PrivateJwk): PublicJwk {
	return {
		kty: privateJwk.kty,
		crv: privateJwk.crv,
		x: privateJwk.x,
		y: privateJwk.y,
		kid: privateJwk.kid,
		alg: "ES256",
		use: "sig",
	};
}

/**
 * The AT Protocol client metadata for `baseUrl`. Loopback mode needs no key. Confidential mode
 * needs the public key and holds it inline in `jwks`.
 */
export function buildClientMetadata(input: {
	baseUrl: string;
	publicJwk?: PublicJwk;
}): ClientMetadata {
	const { baseUrl, publicJwk } = input;
	if (isLoopback(baseUrl)) {
		return atprotoLoopbackClientMetadata(
			clientIdOf(baseUrl),
		) as unknown as ClientMetadata;
	}
	if (!publicJwk) {
		throw new Error("Confidential client metadata needs a public key.");
	}
	return {
		client_id: clientIdOf(baseUrl),
		client_name: CLIENT_NAME,
		client_uri: originOf(baseUrl),
		redirect_uris: [redirectUriOf(baseUrl)],
		grant_types: ["authorization_code", "refresh_token"],
		response_types: ["code"],
		scope: BLUESKY_SCOPE,
		dpop_bound_access_tokens: true,
		application_type: "web",
		token_endpoint_auth_method: "private_key_jwt",
		token_endpoint_auth_signing_alg: "ES256",
		jwks: { keys: [publicJwk] },
	};
}

/**
 * Serves the client metadata. 404 when the key is not set (Bluesky is not configured), 500 when
 * the key is set but malformed. Nothing in a response or a log holds the key.
 */
export function handleClientMetadata(env: {
	BETTER_AUTH_URL: string;
	BLUESKY_CLIENT_PRIVATE_JWK?: string;
}): Response {
	const raw = env.BLUESKY_CLIENT_PRIVATE_JWK;
	if (!raw) return new Response("Not found", { status: 404 });
	let body: ClientMetadata;
	try {
		body = buildClientMetadata({
			baseUrl: env.BETTER_AUTH_URL,
			publicJwk: publicJwkOf(parsePrivateJwk(raw)),
		});
	} catch {
		return Response.json(
			{ error: { code: "bluesky_key_invalid" } },
			{ status: 500 },
		);
	}
	return Response.json(body, {
		headers: { "cache-control": "public, max-age=300" },
	});
}
