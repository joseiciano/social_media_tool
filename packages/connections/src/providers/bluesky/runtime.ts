import { WebcryptoKey } from "@atproto/jwk-webcrypto";
import {
	atprotoLoopbackClientMetadata,
	DidError,
	type DidResolver,
	didDocumentValidator,
	type Fetch,
	type Key,
	OAuthClient,
	type OAuthClientMetadataInput,
	type SessionStore,
	type StateStore,
} from "@atproto/oauth-client";
import { AtprotoDohHandleResolver } from "@atproto-labs/handle-resolver";
import type { AdapterCtx } from "../../contract/types";
import { isTypedError, PermanentError } from "../../errors";
import {
	buildClientMetadata,
	clientIdOf,
	isLoopback,
	parsePrivateJwk,
	publicJwkOf,
} from "./client-metadata";

const DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";
const EC = { name: "ECDSA", namedCurve: "P-256" } as const;

/** What the last vendor call did, kept so a failed library call can be mapped to a typed error. */
export type HttpFailure =
	| { kind: "network" }
	| { kind: "status"; status: number; retryAfterSeconds: number | undefined };

export type RecordingFetch = {
	fetch: Fetch;
	/** The failure of the most recent call, or undefined when that call succeeded. */
	lastFailure(): HttpFailure | undefined;
};

export function retryAfterOf(
	headers: Headers,
	now: number,
): number | undefined {
	const after = Number(headers.get("retry-after"));
	if (headers.has("retry-after") && Number.isFinite(after) && after >= 0) {
		return Math.ceil(after);
	}
	const reset = Number(headers.get("ratelimit-reset"));
	if (headers.has("ratelimit-reset") && Number.isFinite(reset)) {
		return Math.max(1, Math.ceil(reset - now / 1000));
	}
	return undefined;
}

const IP_LITERAL = /^(\d{1,3}(\.\d{1,3}){3}|\[.*\])$/;

/**
 * Every host in a sign-in comes from user input or a DID document, so only public https hosts on
 * port 443 are fetched: no http, no localhost, no IP literal, no other port. Trailing dots are
 * stripped before every comparison (`localhost.` is `localhost`). This checks the spelling of the
 * host only: a public name that resolves to a private address (for example nip.io names) is
 * blocked by Cloudflare's egress, not here.
 */
export function refuseUnsafeUrl(input: string | URL | Request): void {
	const url = new URL(
		typeof input === "string"
			? input
			: input instanceof URL
				? input
				: input.url,
	);
	const host = url.hostname.toLowerCase().replace(/\.+$/, "");
	const unsafe =
		url.protocol !== "https:" ||
		url.port !== "" ||
		host === "" ||
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host.endsWith(".internal") ||
		host.endsWith(".local") ||
		IP_LITERAL.test(host) ||
		!host.includes(".");
	if (unsafe) {
		throw new PermanentError({
			message: "A Bluesky sign-in step pointed at a host that is not allowed.",
			userMessage: "That Bluesky server cannot be used.",
		});
	}
}

function isRedirect(response: Response): boolean {
	return (
		response.type === "opaqueredirect" ||
		(response.status >= 300 && response.status < 400)
	);
}

/**
 * Resolves `did:plc` and `did:web` documents through the guarded fetch. The library's own resolver
 * builds a `Request` with `redirect: "error"`, which a Worker rejects unless a compatibility flag
 * is on, so the library gets this resolver instead. A redirect is refused here.
 */
function createDidResolver(fetch: Fetch): DidResolver {
	return {
		async resolve(did: string, options?: { signal?: AbortSignal }) {
			let url: URL;
			if (did.startsWith("did:plc:")) {
				url = new URL(`/${encodeURIComponent(did)}`, "https://plc.directory/");
			} else if (did.startsWith("did:web:")) {
				const [host, ...path] = did
					.slice("did:web:".length)
					.split(":")
					.map(decodeURIComponent);
				url = new URL(
					path.length > 0
						? `https://${host}/${path.join("/")}/did.json`
						: `https://${host}/.well-known/did.json`,
				);
			} else {
				throw new DidError(
					did,
					"This DID method is not supported",
					"did-method-unsupported",
				);
			}
			const response = await fetch(url, {
				headers: { accept: "application/did+ld+json,application/json" },
				redirect: "error",
				...(options?.signal ? { signal: options.signal } : {}),
			});
			if (!response.ok) {
				await response.body?.cancel();
				throw new DidError(
					did,
					"The DID document was not found",
					"did-not-found",
				);
			}
			const document = didDocumentValidator.parse(await response.json());
			if (document.id !== did) {
				throw new DidError(
					did,
					"The DID document is for another DID",
					"did-invalid",
				);
			}
			return document;
		},
	} as DidResolver;
}

/** Wraps the context fetch. Every vendor call of the library goes through it. */
export function recordingFetch(ctx: AdapterCtx): RecordingFetch {
	let last: HttpFailure | undefined;
	const wrapped: Fetch = async (input, init) => {
		const request = new Request(input, { ...init, redirect: "manual" });
		refuseUnsafeUrl(request);
		try {
			const response = await ctx.fetch(request);
			if (isRedirect(response)) {
				await response.body?.cancel();
				last = { kind: "status", status: 400, retryAfterSeconds: undefined };
				throw new PermanentError({
					message: "A Bluesky sign-in step answered with a redirect.",
					userMessage: "That Bluesky server cannot be used.",
				});
			}
			last =
				response.status >= 400
					? {
							kind: "status",
							status: response.status,
							retryAfterSeconds: retryAfterOf(
								response.headers,
								ctx.now().getTime(),
							),
						}
					: undefined;
			return response;
		} catch (error) {
			if (!isTypedError(error)) last = { kind: "network" };
			throw error;
		}
	};
	return { fetch: wrapped, lastFailure: () => last };
}

/** Imports an EC P-256 private JWK as a WebCrypto key the library can sign with. */
export async function keyFromPrivateJwk(jwk: {
	kty: string;
	crv?: string | undefined;
	x?: string | undefined;
	y?: string | undefined;
	d?: string | undefined;
	kid?: string | undefined;
}): Promise<WebcryptoKey> {
	const privateKey = await crypto.subtle.importKey(
		"jwk",
		{ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d, ext: true },
		EC,
		true,
		["sign"],
	);
	const publicKey = await crypto.subtle.importKey(
		"jwk",
		{ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true },
		EC,
		true,
		["verify"],
	);
	return WebcryptoKey.fromKeypair({ privateKey, publicKey }, jwk.kid);
}

export type ClientStores = {
	stateStore: StateStore;
	sessionStore: SessionStore;
};

/** One in-memory entry store. `captured` holds the last value written. */
export function memoryStore<V>(initial?: [string, V]): {
	store: {
		get(key: string): Promise<V | undefined>;
		set(key: string, value: V): Promise<void>;
		del(key: string): Promise<void>;
	};
	captured(): [string, V] | undefined;
} {
	const map = new Map<string, V>(initial ? [initial] : []);
	let last: [string, V] | undefined;
	return {
		store: {
			get: async (key) => map.get(key),
			set: async (key, value) => {
				map.set(key, value);
				last = [key, value];
			},
			del: async (key) => {
				map.delete(key);
			},
		},
		captured: () => last,
	};
}

export type ClientMode = "loopback" | "confidential";

export function modeOf(env: { BETTER_AUTH_URL: string }): ClientMode {
	return isLoopback(env.BETTER_AUTH_URL) ? "loopback" : "confidential";
}

/**
 * Builds the library client for one call. Nothing is kept between calls: the stores are the
 * caller's in-memory maps, the lock does nothing (connections-core holds the credential row lock),
 * and every request goes through `fetch`. No network call happens at build time.
 */
export async function createBlueskyClient(input: {
	env: {
		BETTER_AUTH_URL: string;
		BLUESKY_CLIENT_PRIVATE_JWK?: string | undefined;
	};
	fetch: Fetch;
	stores: ClientStores;
}): Promise<{ client: OAuthClient; mode: ClientMode }> {
	const { env } = input;
	const mode = modeOf(env);
	let clientMetadata: OAuthClientMetadataInput;
	let keyset: Key[] | undefined;
	if (mode === "loopback") {
		clientMetadata = atprotoLoopbackClientMetadata(
			clientIdOf(env.BETTER_AUTH_URL),
		);
	} else {
		const privateJwk = parsePrivateJwk(env.BLUESKY_CLIENT_PRIVATE_JWK);
		clientMetadata = buildClientMetadata({
			baseUrl: env.BETTER_AUTH_URL,
			publicJwk: publicJwkOf(privateJwk),
		}) as unknown as OAuthClientMetadataInput;
		keyset = [await keyFromPrivateJwk(privateJwk)];
	}
	const client = new OAuthClient({
		responseMode: "query",
		clientMetadata,
		...(keyset ? { keyset } : {}),
		stateStore: input.stores.stateStore,
		sessionStore: input.stores.sessionStore,
		runtimeImplementation: {
			createKey: (algs) =>
				WebcryptoKey.generate(algs, undefined, { extractable: true } as never),
			getRandomValues: (length) =>
				crypto.getRandomValues(new Uint8Array(length)),
			digest: async (data, alg) =>
				new Uint8Array(
					await crypto.subtle.digest(
						{ sha256: "SHA-256", sha384: "SHA-384", sha512: "SHA-512" }[
							alg.name
						],
						data,
					),
				),
			requestLock: async (_name, fn) => fn(),
		},
		didResolver: createDidResolver(input.fetch) as never,
		handleResolver: new AtprotoDohHandleResolver({
			dohEndpoint: DOH_ENDPOINT,
			fetch: input.fetch,
		}),
		fetch: input.fetch,
	});
	return { client, mode };
}
