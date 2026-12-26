import type { InternalStateData, Session } from "@atproto/oauth-client";
import { describe, expect, it } from "vitest";
import {
	isTypedError,
	PermanentError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import { blueskyAdapter } from "./adapter";
import { loginInputOf } from "./authorize";
import {
	createFakePds,
	FAKE_ADA,
	FAKE_GRACE,
	type FakeAccount,
	type FakePds,
} from "./fake-pds";
import {
	createBlueskyClient,
	memoryStore,
	recordingFetch,
	refuseUnsafeUrl,
} from "./runtime";
import { BlueskySecret } from "./secret";
import { blueskyCred, blueskyCtx, blueskyEnv } from "./test-support";

const CALLBACK = "http://127.0.0.1:5173/connect/bluesky/callback";
const confidentialEnv: Env = {
	...blueskyEnv,
	BETTER_AUTH_URL: "https://app.example.test",
};

function ctxFor(fake: FakePds, env: Env = blueskyEnv) {
	return blueskyCtx({ env, fetch: fake.fetch });
}

async function signIn(
	fake: FakePds,
	options: { hint?: string; env?: Env; account?: FakeAccount } = {},
) {
	const ctx = ctxFor(fake, options.env);
	const begun = await blueskyAdapter.beginAuthorization(ctx, {
		redirectUri: "https://ignored.example/callback",
		state: "ignored",
		...(options.hint !== undefined ? { hint: options.hint } : {}),
	});
	const params = await fake.approve(begun.url, options.account);
	// The core stores `pending` encrypted, as JSON.
	const pending = JSON.parse(JSON.stringify(begun.pending));
	const done = await blueskyAdapter.completeAuthorization(ctx, {
		redirectUri: "https://ignored.example/callback",
		params,
		pending,
	});
	return { ctx, begun, params, pending, ...done };
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
	try {
		await run();
	} catch (error) {
		return error;
	}
	return undefined;
}

describe("sign-in in loopback mode", () => {
	it("starts on the server of the handle and ends with a credential for the DID", async () => {
		const fake = createFakePds();
		const { begun, credential } = await signIn(fake, {
			hint: "@ada.bsky.social",
		});

		const url = new URL(begun.url);
		expect(url.origin).toBe("https://bsky.social");
		const par = fake.parOf(begun.url);
		expect(par?.get("state")).toBe(begun.state);
		expect(par?.get("login_hint")).toBe("ada.bsky.social");
		expect(par?.get("redirect_uri")).toBe(CALLBACK);
		expect(par?.get("client_id")).toContain("http://localhost");
		expect(par?.get("scope")).toBe("atproto transition:generic");
		expect(par?.get("code_challenge_method")).toBe("S256");
		expect(fake.calls.map((call) => call.clientAuth).filter(Boolean)).toEqual([
			"none",
			"none",
		]);

		expect(credential.externalAccountId).toBe(FAKE_ADA.did);
		expect(credential.refreshExpiresAt).toBeNull();
		expect(credential.scopes).toEqual(["atproto", "transition:generic"]);
		expect(credential.accessExpiresAt).toBeInstanceOf(Date);
		expect(BlueskySecret.safeParse(credential.secret).success).toBe(true);
		expect(credential.secret).toMatchObject({
			did: FAKE_ADA.did,
			serverUrl: `${FAKE_ADA.pds}/`,
			authMethod: { method: "none" },
			tokenSet: { sub: FAKE_ADA.did, iss: FAKE_ADA.issuer, token_type: "DPoP" },
		});
	});

	it("keeps the server from the DID document, not from the handle text", async () => {
		const fake = createFakePds();
		const { credential } = await signIn(fake, { hint: FAKE_GRACE.handle });
		expect(credential.secret.serverUrl).toBe(`${FAKE_GRACE.pds}/`);
		expect(credential.secret.tokenSet.iss).toBe(FAKE_GRACE.issuer);
		expect(credential.externalAccountId).toBe(FAKE_GRACE.did);
	});

	it("starts at bsky.social when no handle is typed", async () => {
		const fake = createFakePds();
		const { begun, credential } = await signIn(fake, { hint: "  " });
		expect(new URL(begun.url).origin).toBe("https://bsky.social");
		expect(fake.parOf(begun.url)?.has("login_hint")).toBe(false);
		expect(credential.externalAccountId).toBe(FAKE_ADA.did);
	});

	it("starts at bsky.social when the hint is left out", async () => {
		const fake = createFakePds();
		const { credential } = await signIn(fake);
		expect(credential.secret.serverUrl).toBe(`${FAKE_ADA.pds}/`);
	});

	it("gives a session that lists the one account with its handle and name", async () => {
		const fake = createFakePds();
		const { ctx, credential } = await signIn(fake, { hint: FAKE_GRACE.handle });
		const accounts = await blueskyAdapter.listAccounts(
			ctx,
			blueskyCred({
				externalAccountId: credential.externalAccountId,
				secret: credential.secret,
				accessExpiresAt: credential.accessExpiresAt,
			}),
			"bluesky",
		);
		expect(accounts).toEqual([
			{
				platform: "bluesky",
				externalAccountId: FAKE_GRACE.did,
				vendorChannelId: FAKE_GRACE.did,
				handle: `@${FAKE_GRACE.handle}`,
				displayName: "Grace",
			},
		]);
	});
});

describe("sign-in in confidential mode", () => {
	it("authenticates with the client key and names the metadata URL as client id", async () => {
		const fake = createFakePds();
		const { begun, credential } = await signIn(fake, {
			hint: FAKE_ADA.handle,
			env: confidentialEnv,
		});
		const par = fake.parOf(begun.url);
		expect(par?.get("client_id")).toBe(
			"https://app.example.test/connect/bluesky/client-metadata.json",
		);
		expect(par?.get("redirect_uri")).toBe(
			"https://app.example.test/connect/bluesky/callback",
		);
		expect(par?.get("client_assertion_type")).toBe(
			"urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
		);
		expect(fake.calls.map((call) => call.clientAuth).filter(Boolean)).toEqual([
			"private_key_jwt",
			"private_key_jwt",
		]);
		expect(credential.secret.authMethod).toEqual({
			method: "private_key_jwt",
			kid: "bsky-2026-12-15-3c1857bc",
		});
	});

	it("lists the account with a stored session signed in with the key", async () => {
		const fake = createFakePds();
		const { ctx, credential } = await signIn(fake, {
			hint: FAKE_ADA.handle,
			env: confidentialEnv,
		});
		const accounts = await blueskyAdapter.listAccounts(
			ctx,
			blueskyCred({ secret: credential.secret }),
			"bluesky",
		);
		expect(accounts[0]?.vendorChannelId).toBe(FAKE_ADA.did);
	});

	it("reports a missing key as a permanent error with a fixed sentence", async () => {
		const fake = createFakePds();
		const env = {
			...confidentialEnv,
			BLUESKY_CLIENT_PRIVATE_JWK: "",
		} as Env;
		const error = await caught(() =>
			blueskyAdapter.beginAuthorization(ctxFor(fake, env), {
				redirectUri: "x",
				state: "x",
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect(fake.calls).toEqual([]);
	});
});

describe("refusals", () => {
	it("throws a typed error on access_denied that names no token, DID or handle", async () => {
		const fake = createFakePds();
		const { begun, pending } = await (async () => {
			const ctx = ctxFor(fake);
			const result = await blueskyAdapter.beginAuthorization(ctx, {
				redirectUri: "x",
				state: "x",
				hint: FAKE_ADA.handle,
			});
			return { begun: result, pending: result.pending };
		})();
		const error = await caught(() =>
			blueskyAdapter.completeAuthorization(ctxFor(fake), {
				redirectUri: "x",
				params: new URLSearchParams({
					error: "access_denied",
					state: begun.state,
				}),
				pending,
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		const text = `${(error as PermanentError).message} ${(error as PermanentError).userMessage}`;
		expect(text).not.toContain(FAKE_ADA.did);
		expect(text).not.toContain(FAKE_ADA.handle);
		expect(text).not.toContain(begun.state);
	});

	it("refuses a callback with another state", async () => {
		const fake = createFakePds();
		const ctx = ctxFor(fake);
		const begun = await blueskyAdapter.beginAuthorization(ctx, {
			redirectUri: "x",
			state: "x",
			hint: FAKE_ADA.handle,
		});
		const params = await fake.approve(begun.url);
		params.set("state", "some-other-state");
		const error = await caught(() =>
			blueskyAdapter.completeAuthorization(ctx, {
				redirectUri: "x",
				params,
				pending: begun.pending,
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect(
			fake.calls.filter((call) => call.url.endsWith("/oauth/token")),
		).toEqual([]);
	});

	it("refuses a callback from another issuer", async () => {
		const fake = createFakePds();
		const ctx = ctxFor(fake);
		const begun = await blueskyAdapter.beginAuthorization(ctx, {
			redirectUri: "x",
			state: "x",
			hint: FAKE_ADA.handle,
		});
		const params = await fake.approve(begun.url);
		params.set("iss", "https://evil.example");
		const error = await caught(() =>
			blueskyAdapter.completeAuthorization(ctx, {
				redirectUri: "x",
				params,
				pending: begun.pending,
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect(
			fake.calls.filter((call) => call.url.endsWith("/oauth/token")),
		).toEqual([]);
	});

	it("refuses a callback with no saved start or no code", async () => {
		const fake = createFakePds();
		const ctx = ctxFor(fake);
		const none = await caught(() =>
			blueskyAdapter.completeAuthorization(ctx, {
				redirectUri: "x",
				params: new URLSearchParams({ code: "c", state: "s" }),
				pending: null,
			}),
		);
		expect(none).toBeInstanceOf(PermanentError);
		const begun = await blueskyAdapter.beginAuthorization(ctx, {
			redirectUri: "x",
			state: "x",
		});
		const noCode = await caught(() =>
			blueskyAdapter.completeAuthorization(ctx, {
				redirectUri: "x",
				params: new URLSearchParams({ state: begun.state }),
				pending: begun.pending,
			}),
		);
		expect(noCode).toBeInstanceOf(PermanentError);
	});

	it("refuses a code the server does not know, with a fixed sentence", async () => {
		const fake = createFakePds();
		const ctx = ctxFor(fake);
		const begun = await blueskyAdapter.beginAuthorization(ctx, {
			redirectUri: "x",
			state: "x",
		});
		const error = await caught(() =>
			blueskyAdapter.completeAuthorization(ctx, {
				redirectUri: "x",
				params: new URLSearchParams({
					code: "fake-code-secret-value",
					state: begun.state,
					iss: "https://bsky.social",
				}),
				pending: begun.pending,
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).message).not.toContain(
			"fake-code-secret-value",
		);
	});

	it("uses a code once", async () => {
		const fake = createFakePds();
		const ctx = ctxFor(fake);
		const begun = await blueskyAdapter.beginAuthorization(ctx, {
			redirectUri: "x",
			state: "x",
		});
		const params = await fake.approve(begun.url);
		const input = { redirectUri: "x", params, pending: begun.pending };
		await blueskyAdapter.completeAuthorization(ctx, input);
		const second = await caught(() =>
			blueskyAdapter.completeAuthorization(ctx, input),
		);
		expect(second).toBeInstanceOf(PermanentError);
	});
});

describe("handle input", () => {
	it.each([
		["you.bsky.social", "you.bsky.social"],
		["@you.bsky.social", "you.bsky.social"],
		["  you.example.com  ", "you.example.com"],
		["did:plc:adaadaadaadaadaadaadaada", "did:plc:adaadaadaadaadaadaadaada"],
		["", "https://bsky.social"],
		[undefined, "https://bsky.social"],
	])("%j -> %j", (hint, expected) => {
		expect(loginInputOf(hint)).toBe(expected);
	});

	it.each([
		"https://evil.example",
		"http://localhost:8080",
		"ada",
		"not a handle",
		"you.bsky.social/extra",
		"x".repeat(300),
	])("refuses %j before any request", async (hint) => {
		const fake = createFakePds();
		const error = await caught(() =>
			blueskyAdapter.beginAuthorization(ctxFor(fake), {
				redirectUri: "x",
				state: "x",
				hint,
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect(fake.calls).toEqual([]);
	});

	it("says the handle was not found for an unknown account", async () => {
		const fake = createFakePds();
		const error = await caught(() =>
			blueskyAdapter.beginAuthorization(ctxFor(fake), {
				redirectUri: "x",
				state: "x",
				hint: "nobody.example.com",
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toContain(
			"find that Bluesky",
		);
	});
});

describe("hosts that are not allowed", () => {
	it.each([
		"did:web:localhost%3A8787",
		"did:web:127.0.0.1",
		"did:web:intranet",
	])("%s makes no request to a private host", async (did) => {
		const seen: string[] = [];
		const spy: typeof fetch = async (input, init) => {
			seen.push(new Request(input, init).url);
			return new Response("{}", { status: 404 });
		};
		const error = await caught(() =>
			blueskyAdapter.beginAuthorization(blueskyCtx({ fetch: spy }), {
				redirectUri: "x",
				state: "x",
				hint: did,
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect(seen).toEqual([]);
	});

	it("refuses an http or private address before the request leaves", () => {
		for (const url of [
			"http://pds.example.test/x",
			"https://localhost/x",
			"https://127.0.0.1/x",
			"https://[::1]/x",
			"https://pds.example.test:8443/x",
			"https://host.internal/x",
		]) {
			expect(() => refuseUnsafeUrl(url)).toThrow(PermanentError);
		}
		expect(() => refuseUnsafeUrl("https://bsky.social/x")).not.toThrow();
	});

	it("refuses a DID document that sits behind a redirect", async () => {
		const fake = createFakePds();
		const redirecting: typeof fetch = async (input, init) =>
			new Request(input, init).url.startsWith("https://plc.directory")
				? new Response(null, {
						status: 302,
						headers: { location: "https://evil.example/doc" },
					})
				: fake.fetch(input, init);
		const error = await caught(() =>
			blueskyAdapter.beginAuthorization(blueskyCtx({ fetch: redirecting }), {
				redirectUri: "x",
				state: "x",
				hint: FAKE_ADA.handle,
			}),
		);
		expect(isTypedError(error)).toBe(true);
		expect(fake.calls).toEqual([]);
	});

	it("maps a 401 from the sign-in servers to a permanent error, not a reconnect", async () => {
		const error = await caught(() =>
			blueskyAdapter.beginAuthorization(
				blueskyCtx({
					fetch: (async () =>
						new Response("{}", { status: 401 })) as typeof fetch,
				}),
				{ redirectUri: "x", state: "x", hint: FAKE_ADA.handle },
			),
		);
		expect(error).toBeInstanceOf(PermanentError);
	});
});

describe("redirects and trailing dots", () => {
	function redirectingOn(
		fake: FakePds,
		match: (url: string) => boolean,
		seen: string[] = [],
	): typeof fetch {
		return (async (input, init) => {
			const request = new Request(input, init);
			seen.push(request.url);
			if (!match(request.url)) return fake.fetch(request);
			// Like a real fetch: only a request in "follow" mode goes on to the target.
			if (request.redirect === "follow") {
				seen.push("http://127.0.0.1/");
				return new Response("{}", { status: 200 });
			}
			return new Response(null, {
				status: 307,
				headers: { location: "http://127.0.0.1/" },
			});
		}) as typeof fetch;
	}

	it("refuses a pushed authorization request that answers with a redirect", async () => {
		const fake = createFakePds();
		const seen: string[] = [];
		const error = await caught(() =>
			blueskyAdapter.beginAuthorization(
				blueskyCtx({
					fetch: redirectingOn(fake, (url) => url.endsWith("/oauth/par"), seen),
				}),
				{ redirectUri: "x", state: "x", hint: FAKE_ADA.handle },
			),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect(seen).not.toContain("http://127.0.0.1/");
	});

	it("refuses a token request that answers with a redirect", async () => {
		const fake = createFakePds();
		const seen: string[] = [];
		const ctx = blueskyCtx({
			fetch: redirectingOn(fake, (url) => url.endsWith("/oauth/token"), seen),
		});
		const begun = await blueskyAdapter.beginAuthorization(ctx, {
			redirectUri: "x",
			state: "x",
			hint: FAKE_ADA.handle,
		});
		const params = await fake.approve(begun.url);
		const error = await caught(() =>
			blueskyAdapter.completeAuthorization(ctx, {
				redirectUri: "x",
				params,
				pending: JSON.parse(JSON.stringify(begun.pending)),
			}),
		);
		expect(isTypedError(error)).toBe(true);
		expect(error).toBeInstanceOf(PermanentError);
		expect(seen).not.toContain("http://127.0.0.1/");
	});

	it("refuses a PDS call that answers with a redirect", async () => {
		const fake = createFakePds();
		const seen: string[] = [];
		const error = await caught(() =>
			blueskyAdapter.listAccounts(
				blueskyCtx({
					fetch: redirectingOn(fake, (url) => url.includes("getProfile"), seen),
				}),
				blueskyCred(),
				"bluesky",
			),
		);
		expect(isTypedError(error)).toBe(true);
		expect(error).not.toBeInstanceOf(ReconnectNeededError);
		expect(seen).not.toContain("http://127.0.0.1/");
	});

	it("forces manual redirect mode on every call, also for a Request that follows", async () => {
		let mode: string | undefined;
		const ctx = blueskyCtx({
			fetch: (async (input: Request) => {
				mode = input.redirect;
				return new Response("{}");
			}) as unknown as typeof fetch,
		});
		const { fetch: guarded } = recordingFetch(ctx);
		await guarded(new Request("https://bsky.social/x", { redirect: "follow" }));
		expect(mode).toBe("manual");
	});

	it.each([
		"https://localhost./x",
		"https://foo.internal./x",
		"https://printer.local./x",
		"https://x.localhost./x",
		"https://127.0.0.1./x",
		"https://intranet./x",
		"https://localhost.../x",
	])("refuses %s", (url) => {
		expect(() => refuseUnsafeUrl(url)).toThrow(PermanentError);
	});

	it("still accepts a public host written with a trailing dot", () => {
		expect(() => refuseUnsafeUrl("https://bsky.social./x")).not.toThrow();
	});

	it.each(["did:web:localhost.", "did:web:foo.internal.", "did:plc:abc."])(
		"does not accept the DID %s",
		(did) => {
			expect(() => loginInputOf(did)).toThrow(PermanentError);
		},
	);
});

describe("vendor failures while connecting", () => {
	function failing(status: number, headers: HeadersInit = {}): typeof fetch {
		return (async () =>
			new Response("{}", { status, headers })) as typeof fetch;
	}

	it("maps a network error, a 5xx and a 429 to retryable errors", async () => {
		const hint = FAKE_ADA.handle;
		const network = await caught(() =>
			blueskyAdapter.beginAuthorization(
				blueskyCtx({
					fetch: (async () => {
						throw new TypeError("fetch failed");
					}) as typeof fetch,
				}),
				{ redirectUri: "x", state: "x", hint },
			),
		);
		expect(network).toBeInstanceOf(RetryableError);
		const server = await caught(() =>
			blueskyAdapter.beginAuthorization(blueskyCtx({ fetch: failing(503) }), {
				redirectUri: "x",
				state: "x",
				hint,
			}),
		);
		expect(server).toBeInstanceOf(RetryableError);
		const limited = await caught(() =>
			blueskyAdapter.beginAuthorization(
				blueskyCtx({ fetch: failing(429, { "retry-after": "7" }) }),
				{ redirectUri: "x", state: "x", hint },
			),
		);
		expect(limited).toBeInstanceOf(RetryableError);
		expect((limited as RetryableError).retryAfterSeconds).toBe(7);
	});

	it("maps a refused token request to a permanent error", async () => {
		const fake = createFakePds();
		const ctx = ctxFor(fake);
		const begun = await blueskyAdapter.beginAuthorization(ctx, {
			redirectUri: "x",
			state: "x",
		});
		const params = await fake.approve(begun.url);
		const refuse: typeof fetch = async (input, init) =>
			new Request(input, init).url.endsWith("/oauth/token")
				? new Response("{}", { status: 400 })
				: fake.fetch(input, init);
		const error = await caught(() =>
			blueskyAdapter.completeAuthorization(blueskyCtx({ fetch: refuse }), {
				redirectUri: "x",
				params,
				pending: begun.pending,
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
	});
});

describe("listAccounts", () => {
	it("reads the profile through a DPoP request with the proxy header", async () => {
		const fake = createFakePds();
		let proxy: string | null = null;
		const spy: typeof fetch = async (input, init) => {
			const request = new Request(input, init);
			if (request.url.includes("getProfile")) {
				proxy = request.headers.get("atproto-proxy");
				expect(request.headers.get("dpop")).toBeTruthy();
				expect(request.headers.get("authorization")).toMatch(/^DPoP /);
			}
			return fake.fetch(input, init);
		};
		await blueskyAdapter.listAccounts(
			blueskyCtx({ fetch: spy }),
			blueskyCred(),
			"bluesky",
		);
		expect(proxy).toBe("did:web:api.bsky.app#bsky_appview");
	});

	it("uses the handle as the name when the profile has none", async () => {
		const plain: FakeAccount = { ...FAKE_ADA, displayName: "" };
		const fake = createFakePds([plain]);
		const [account] = await blueskyAdapter.listAccounts(
			ctxFor(fake),
			blueskyCred(),
			"bluesky",
		);
		expect(account?.displayName).toBe(FAKE_ADA.handle);
	});

	it("refuses a profile of another DID", async () => {
		const fake = createFakePds();
		const other: typeof fetch = async (input, init) => {
			const response = await fake.fetch(input, init);
			return new Request(input, init).url.includes("getProfile") && response.ok
				? Response.json({ did: "did:plc:other", handle: "other.test" })
				: response;
		};
		const error = await caught(() =>
			blueskyAdapter.listAccounts(
				blueskyCtx({ fetch: other }),
				blueskyCred(),
				"bluesky",
			),
		);
		expect(error).toBeInstanceOf(PermanentError);
	});

	it("asks for a refresh instead of refreshing in memory when the token is about to end", async () => {
		const fake = createFakePds();
		const cred = blueskyCred();
		cred.secret.tokenSet.expires_at = new Date(
			Date.now() + 5_000,
		).toISOString();
		const error = await caught(() =>
			blueskyAdapter.listAccounts(ctxFor(fake), cred, "bluesky"),
		);
		expect(error).toBeInstanceOf(RetryableError);
		expect(fake.calls).toEqual([]);
	});

	it("needs the reconnect when the server no longer accepts the token", async () => {
		const fake = createFakePds();
		const cred = blueskyCred();
		cred.secret.tokenSet.access_token = "revoked-token";
		cred.secret.tokenSet.refresh_token = "revoked-refresh-token";
		const error = await caught(() =>
			blueskyAdapter.listAccounts(ctxFor(fake), cred, "bluesky"),
		);
		expect(error).toBeInstanceOf(ReconnectNeededError);
	});

	it("needs the reconnect when the client key of the session is gone", async () => {
		const fake = createFakePds();
		const cred = blueskyCred();
		cred.secret.authMethod = { method: "private_key_jwt", kid: "old-key" };
		const error = await caught(() =>
			blueskyAdapter.listAccounts(
				ctxFor(fake, confidentialEnv),
				cred,
				"bluesky",
			),
		);
		expect(error).toBeInstanceOf(ReconnectNeededError);
	});
});

describe("createBlueskyClient", () => {
	const noNetwork = (async () => {
		throw new Error("no network at build time");
	}) as typeof fetch;

	it.each([
		["loopback", blueskyEnv, "loopback"],
		["confidential", confidentialEnv, "confidential"],
	] as const)(
		"builds in %s mode without a network call",
		async (_name, env, mode) => {
			const built = await createBlueskyClient({
				env,
				fetch: noNetwork,
				stores: {
					stateStore: memoryStore<InternalStateData>().store,
					sessionStore: memoryStore<Session>().store,
				},
			});
			expect(built.mode).toBe(mode);
			const clientId = built.client.clientMetadata.client_id ?? "";
			if (mode === "loopback") expect(clientId).toContain("http://localhost");
			else {
				expect(clientId).toBe(
					"https://app.example.test/connect/bluesky/client-metadata.json",
				);
			}
		},
	);

	it("does not take the lock of the library", async () => {
		const built = await createBlueskyClient({
			env: blueskyEnv,
			fetch: noNetwork,
			stores: {
				stateStore: memoryStore<InternalStateData>().store,
				sessionStore: memoryStore<Session>().store,
			},
		});
		let ran = 0;
		const value = await built.client.runtime.usingLock("any", async () => {
			ran += 1;
			return 7;
		});
		expect(value).toBe(7);
		expect(ran).toBe(1);
		expect(built.client.runtime.hasImplementationLock).toBe(true);
	});
});
