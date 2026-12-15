import { env } from "cloudflare:workers";
import { WebcryptoKey } from "@atproto/jwk-webcrypto";
import {
	OAuthClient,
	parseAtprotoLoopbackClientId,
} from "@atproto/oauth-client";
import { describe, expect, it } from "vitest";
import { makeBlueskyKey } from "../../../scripts/make-bluesky-key.mjs";
import {
	BLUESKY_SCOPE,
	buildClientMetadata,
	clientIdOf,
	handleClientMetadata,
	isLoopback,
	type PrivateJwk,
	parsePrivateJwk,
	publicJwkOf,
	redirectUriOf,
} from "./client-metadata";

const BASE = "https://app.example.test";
const PRIVATE_FIELDS = ["d", "p", "q", "dp", "dq", "qi", "k"];

async function makeKey(): Promise<{ jwk: PrivateJwk; key: WebcryptoKey }> {
	const key = await WebcryptoKey.generate(["ES256"], "bsky-test-key", {
		extractable: true,
	} as never);
	const exported = await crypto.subtle.exportKey(
		"jwk",
		key.cryptoKeyPair.privateKey,
	);
	return {
		key,
		jwk: parsePrivateJwk(JSON.stringify({ ...exported, kid: "bsky-test-key" })),
	};
}

async function keyFromJwk(raw: string): Promise<WebcryptoKey> {
	const jwk = parsePrivateJwk(raw);
	const algorithm = { name: "ECDSA", namedCurve: "P-256" };
	const privateKey = await crypto.subtle.importKey(
		"jwk",
		{ ...jwk, ext: true },
		algorithm,
		true,
		["sign"],
	);
	const publicKey = await crypto.subtle.importKey(
		"jwk",
		{ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true },
		algorithm,
		true,
		["verify"],
	);
	return WebcryptoKey.fromKeypair({ privateKey, publicKey }, jwk.kid);
}

function keysOf(value: unknown): string[] {
	if (Array.isArray(value)) return value.flatMap(keysOf);
	if (value && typeof value === "object") {
		return Object.entries(value).flatMap(([key, inner]) => [
			key,
			...keysOf(inner),
		]);
	}
	return [];
}

function newClient(
	clientMetadata: ConstructorParameters<
		typeof OAuthClient
	>[0]["clientMetadata"],
	keyset?: ConstructorParameters<typeof OAuthClient>[0]["keyset"],
) {
	return new OAuthClient({
		responseMode: "query",
		clientMetadata,
		keyset,
		stateStore: {
			set: async () => {},
			get: async () => undefined,
			del: async () => {},
		},
		sessionStore: {
			set: async () => {},
			get: async () => undefined,
			del: async () => {},
		},
		runtimeImplementation: {
			createKey: (algs) => WebcryptoKey.generate(algs),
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
		},
		handleResolver: { resolve: async () => null } as never,
		fetch: (async () => {
			throw new Error("no network in this test");
		}) as typeof fetch,
	});
}

describe("the AT Protocol packages in a Worker", () => {
	it("import in workerd and build a client object with a WebCrypto key", async () => {
		const { jwk, key } = await makeKey();
		const metadata = buildClientMetadata({
			baseUrl: BASE,
			publicJwk: publicJwkOf(jwk),
		});
		const client = newClient(metadata as never, [key]);
		expect(client.clientMetadata.client_id).toBe(
			`${BASE}/connect/bluesky/client-metadata.json`,
		);
	});
});

describe("isLoopback", () => {
	it.each([
		["http://localhost:5173", true],
		["http://127.0.0.1:5173", true],
		["https://app.example.test", false],
		["https://localhost.evil.example", false],
		["http://app.example.test", false],
		["http://localhost.evil.example", false],
		["http://127.0.0.1.nip.io", false],
		["not a url", false],
	])("%s -> %s", (url, expected) => {
		expect(isLoopback(url)).toBe(expected);
	});
});

describe("publicJwkOf", () => {
	it("keeps the public fields and the kid and drops every private one", async () => {
		const { jwk } = await makeKey();
		const publicJwk = publicJwkOf({
			...jwk,
			p: "x",
			q: "x",
			dp: "x",
			dq: "x",
			qi: "x",
		} as PrivateJwk);
		expect(publicJwk).toEqual({
			kty: "EC",
			crv: "P-256",
			x: jwk.x,
			y: jwk.y,
			kid: "bsky-test-key",
			alg: "ES256",
			use: "sig",
		});
	});
});

describe("parsePrivateJwk", () => {
	it("rejects bad input without echoing it", () => {
		for (const bad of [undefined, "", "not json", "{}", '{"kty":"RSA"}']) {
			expect(() => parsePrivateJwk(bad)).toThrow(/BLUESKY_CLIENT_PRIVATE_JWK/);
		}
		try {
			parsePrivateJwk('{"kty":"EC","d":"top-secret"}');
		} catch (error) {
			expect(String(error)).not.toContain("top-secret");
		}
	});
});

describe("confidential metadata", () => {
	it("passes the library validator and holds the public key only", async () => {
		const { jwk, key } = await makeKey();
		const metadata = buildClientMetadata({
			baseUrl: `${BASE}/`,
			publicJwk: publicJwkOf(jwk),
		});
		expect(metadata).toMatchObject({
			client_id: `${BASE}/connect/bluesky/client-metadata.json`,
			client_uri: BASE,
			redirect_uris: [`${BASE}/connect/bluesky/callback`],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			scope: "atproto transition:generic",
			dpop_bound_access_tokens: true,
			application_type: "web",
			token_endpoint_auth_method: "private_key_jwt",
			token_endpoint_auth_signing_alg: "ES256",
		});
		expect(metadata.client_name).toBeTruthy();
		const client = newClient(metadata as never, [key]);
		expect(client.jwks.keys).toHaveLength(1);
		const names = keysOf(metadata);
		for (const field of PRIVATE_FIELDS) expect(names).not.toContain(field);
		expect(JSON.stringify(metadata)).not.toContain(jwk.d);
	});

	it("is refused by the library validator when the signing key is not in jwks", async () => {
		const { jwk } = await makeKey();
		const other = await makeKey();
		const metadata = buildClientMetadata({
			baseUrl: BASE,
			publicJwk: { ...publicJwkOf(jwk), kid: "another-key" },
		});
		expect(() => newClient(metadata as never, [other.key])).toThrow(/jwks/);
	});

	it("needs a public key", () => {
		expect(() => buildClientMetadata({ baseUrl: BASE })).toThrow(/public key/);
	});
});

describe("loopback mode", () => {
	it("builds a client id with redirect_uri and scope and needs no key", () => {
		const clientId = clientIdOf("http://localhost:5173");
		const url = new URL(clientId);
		expect(url.origin).toBe("http://localhost");
		expect(url.searchParams.getAll("redirect_uri")).toEqual([
			"http://127.0.0.1:5173/connect/bluesky/callback",
		]);
		expect(url.searchParams.get("scope")).toBe(BLUESKY_SCOPE);
		expect(parseAtprotoLoopbackClientId(clientId)).toEqual({
			scope: BLUESKY_SCOPE,
			redirect_uris: ["http://127.0.0.1:5173/connect/bluesky/callback"],
		});
	});

	it("uses the IP literal as it is", () => {
		expect(redirectUriOf("http://127.0.0.1:5199")).toBe(
			"http://127.0.0.1:5199/connect/bluesky/callback",
		);
	});

	it("builds public client metadata that the library accepts without a keyset", () => {
		const metadata = buildClientMetadata({ baseUrl: "http://localhost:5173" });
		expect(metadata.token_endpoint_auth_method).toBe("none");
		expect(metadata.jwks).toBeUndefined();
		expect(metadata.scope).toBe(BLUESKY_SCOPE);
		const client = newClient(metadata as never);
		expect(client.clientMetadata.client_id).toBe(
			clientIdOf("http://localhost:5173"),
		);
	});
});

describe("handleClientMetadata", () => {
	const jwk = env.BLUESKY_CLIENT_PRIVATE_JWK;

	it("returns 404 when the key is not set", async () => {
		const response = handleClientMetadata({ BETTER_AUTH_URL: BASE });
		expect(response.status).toBe(404);
		expect(
			handleClientMetadata({
				BETTER_AUTH_URL: BASE,
				BLUESKY_CLIENT_PRIVATE_JWK: "",
			}).status,
		).toBe(404);
	});

	it("serves 200 JSON whose client_id is the request URL and holds no private field", async () => {
		const response = handleClientMetadata({
			BETTER_AUTH_URL: BASE,
			BLUESKY_CLIENT_PRIVATE_JWK: jwk,
		});
		expect(response.status).toBe(200);
		expect(response.redirected).toBe(false);
		expect(response.headers.get("content-type")).toContain("application/json");
		const body = (await response.json()) as { client_id: string };
		expect(body.client_id).toBe(`${BASE}/connect/bluesky/client-metadata.json`);
		for (const field of PRIVATE_FIELDS)
			expect(keysOf(body)).not.toContain(field);
		expect(JSON.stringify(body)).not.toContain(parsePrivateJwk(jwk).d);
		newClient(body as never, [await keyFromJwk(jwk)]);
	});

	it("serves loopback metadata in local dev", async () => {
		const response = handleClientMetadata({
			BETTER_AUTH_URL: "http://localhost:5173",
			BLUESKY_CLIENT_PRIVATE_JWK: jwk,
		});
		expect(response.status).toBe(200);
		const body = (await response.json()) as { client_id: string };
		expect(body.client_id).toBe(clientIdOf("http://localhost:5173"));
	});

	it("returns 500 without the key when the key is malformed", async () => {
		const response = handleClientMetadata({
			BETTER_AUTH_URL: BASE,
			BLUESKY_CLIENT_PRIVATE_JWK: '{"kty":"EC","d":"top-secret"}',
		});
		expect(response.status).toBe(500);
		expect(await response.text()).not.toContain("top-secret");
	});
});

describe("the key script", () => {
	it("makes an ES256 JWK with a kid that the metadata builder and the library accept", async () => {
		const made = await makeBlueskyKey(new Date("2026-12-14T00:00:00Z"));
		expect(made.kid).toMatch(/^bsky-2026-12-14-[0-9a-f]{8}$/);
		const jwk = parsePrivateJwk(JSON.stringify(made));
		const metadata = buildClientMetadata({
			baseUrl: BASE,
			publicJwk: publicJwkOf(jwk),
		});
		newClient(metadata as never, [await keyFromJwk(JSON.stringify(made))]);
		expect(JSON.stringify(metadata)).not.toContain(made.d);
	});

	it("makes a different key each time", async () => {
		const [a, b] = [await makeBlueskyKey(), await makeBlueskyKey()];
		expect(a.d).not.toBe(b.d);
	});
});
