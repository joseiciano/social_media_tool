/**
 * A scripted AT Protocol world for tests: handle lookup over DNS-over-HTTPS, the PLC directory,
 * a PDS and its authorization server (PAR, DPoP with a server nonce, token). It checks what a real
 * server checks (DPoP signature, method, URL and nonce, PKCE, the key the code is bound to) so a
 * test fails when the adapter sends something a real server would refuse.
 * Tests pass `fake.fetch` as `ctx.fetch`. Nothing here touches the network.
 */

export type FakeAccount = {
	did: string;
	handle: string;
	displayName?: string;
	/** The user's PDS, for example `https://pds.example.test`. */
	pds: string;
	/** The authorization server of that PDS, for example `https://bsky.social`. */
	issuer: string;
};

export type FakeCall = {
	method: string;
	url: string;
	/** For a token or PAR request: how the client authenticated. */
	clientAuth?: "private_key_jwt" | "none";
};

export const FAKE_ADA: FakeAccount = {
	did: "did:plc:adaadaadaadaadaadaadaada",
	handle: "ada.bsky.social",
	displayName: "Ada",
	pds: "https://pds.example.test",
	issuer: "https://bsky.social",
};

export const FAKE_GRACE: FakeAccount = {
	did: "did:plc:gracegracegracegracegrac",
	handle: "grace.selfhost.test",
	displayName: "Grace",
	pds: "https://pds.selfhost.test",
	issuer: "https://auth.selfhost.test",
};

/** The token the fake accepts for `FAKE_ADA` without a sign-in: the one in `blueskySecret()`. */
export const FAKE_ADA_TOKEN = "access-token-value";

const encoder = new TextEncoder();

function b64urlToBytes(value: string): Uint8Array<ArrayBuffer> {
	const padded = value.replace(/-/g, "+").replace(/_/g, "/");
	const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function bytesToB64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

async function sha256b64url(text: string): Promise<string> {
	return bytesToB64url(
		new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text))),
	);
}

type Jwk = { kty: string; crv: string; x: string; y: string };

type Proof = { jkt: string; payload: Record<string, unknown> };

async function readProof(
	header: string | null,
	method: string,
	url: URL,
	nonce: string,
): Promise<{ proof: Proof } | { error: "invalid" | "nonce" }> {
	if (!header) return { error: "invalid" };
	const [h, p, s] = header.split(".");
	if (!h || !p || !s) return { error: "invalid" };
	try {
		const head = JSON.parse(new TextDecoder().decode(b64urlToBytes(h))) as {
			typ?: string;
			alg?: string;
			jwk?: Jwk & { d?: string };
		};
		const payload = JSON.parse(
			new TextDecoder().decode(b64urlToBytes(p)),
		) as Record<string, unknown>;
		if (head.typ !== "dpop+jwt" || head.alg !== "ES256" || !head.jwk) {
			return { error: "invalid" };
		}
		if (head.jwk.d) return { error: "invalid" };
		const key = await crypto.subtle.importKey(
			"jwk",
			head.jwk,
			{ name: "ECDSA", namedCurve: "P-256" },
			false,
			["verify"],
		);
		const signed = await crypto.subtle.verify(
			{ name: "ECDSA", hash: "SHA-256" },
			key,
			b64urlToBytes(s),
			encoder.encode(`${h}.${p}`),
		);
		if (!signed) return { error: "invalid" };
		const htu = `${url.origin}${url.pathname}`;
		if (payload.htm !== method || payload.htu !== htu) {
			return { error: "invalid" };
		}
		if (payload.nonce !== nonce) return { error: "nonce" };
		const { kty, crv, x, y } = head.jwk;
		return {
			proof: {
				jkt: await sha256b64url(JSON.stringify({ crv, kty, x, y })),
				payload,
			},
		};
	} catch {
		return { error: "invalid" };
	}
}

type ParEntry = {
	params: URLSearchParams;
	jkt: string;
	issuer: string;
};

type CodeEntry = ParEntry & { account: FakeAccount };

export type FakePdsOptions = {
	/** The video service of the fake world. */
	video?: FakeVideoOptions;
	/** The first N `createRecord` calls store the record, then fail the request with a network error (the answer is lost). */
	loseCreateAnswers?: number;
	/** The authorization server metadata has no `revocation_endpoint`. */
	noRevocationEndpoint?: boolean;
	/** The revocation endpoint answers with this status and revokes nothing. */
	revocationStatus?: number;
	/** The token endpoint answers a refresh with this status and a JSON error body. */
	refreshFailure?: { status: number; error: string };
	/** The public AppView of the fake world (`public.api.bsky.app`, no sign-in). */
	appview?: FakeAppviewOptions;
};

export type FakePostCounts = {
	likeCount?: number;
	replyCount?: number;
	repostCount?: number;
	quoteCount?: number;
};

export type FakeAppviewOptions = {
	/** Counts by post URI; a URI that is not here is not returned (a deleted post). */
	posts?: Record<string, FakePostCounts>;
	/** Follower count by DID; an account of the fake world without an entry has 12. */
	followers?: Record<string, number>;
	/** Every request gets this status and an empty JSON body. */
	status?: number;
};

export type FakeAppviewRequest = {
	url: string;
	/** True when the request carried an `Authorization` or `DPoP` header. */
	authenticated: boolean;
};

import {
	createFakeVideoService,
	type FakeVideoOptions,
	type FakeVideoService,
	type ServiceClaims,
} from "./fake-video-service";

export const FAKE_ADA_REFRESH_TOKEN = "refresh-token-value";

export type FakePds = {
	fetch: typeof fetch;
	calls: FakeCall[];
	/** Records written by `createRecord`, by `at://` URI. */
	records: Map<string, { rkey: string; value: unknown }>;
	/** The fake video service (uploads and polls). */
	video: FakeVideoService;
	/** Every request the public AppView got. */
	appview: FakeAppviewRequest[];
	/** The user signs in and approves: the callback parameters the app would receive. */
	approve(
		authorizeUrl: string,
		account?: FakeAccount,
	): Promise<URLSearchParams>;
	/** The parameters the app sent in the pushed authorization request. */
	parOf(authorizeUrl: string): URLSearchParams | undefined;
};

export function createFakePds(
	accounts: FakeAccount[] = [FAKE_ADA, FAKE_GRACE],
	options: FakePdsOptions = {},
): FakePds {
	const calls: FakeCall[] = [];
	const nonce = "fake-server-nonce-1";
	const pars = new Map<string, ParEntry>();
	const codes = new Map<string, CodeEntry>();
	const tokens = new Map<string, FakeAccount>();
	const ada = accounts.find((account) => account.did === FAKE_ADA.did);
	if (ada) tokens.set(FAKE_ADA_TOKEN, ada);
	const refreshTokens = new Map<string, FakeAccount>();
	if (ada) refreshTokens.set(FAKE_ADA_REFRESH_TOKEN, ada);
	let counter = 0;
	let lostAnswers = options.loseCreateAnswers ?? 0;
	const records = new Map<string, { rkey: string; value: unknown }>();
	const serviceTokens = new Map<string, ServiceClaims>();
	const video = createFakeVideoService(options.video ?? {}, (token) =>
		serviceTokens.get(token),
	);

	const appview: FakeAppviewRequest[] = [];
	function handleAppview(request: Request, url: URL): Response {
		appview.push({
			url: url.href,
			authenticated:
				request.headers.has("authorization") || request.headers.has("dpop"),
		});
		const status = options.appview?.status;
		if (status) return Response.json({}, { status });
		if (url.pathname === "/xrpc/app.bsky.feed.getPosts") {
			const uris = url.searchParams.getAll("uris");
			if (uris.length === 0 || uris.length > 25) {
				return Response.json({ error: "InvalidRequest" }, { status: 400 });
			}
			const posts = options.appview?.posts ?? {};
			return Response.json({
				posts: uris.flatMap((uri) => {
					const counts = posts[uri];
					return counts ? [{ uri, ...counts }] : [];
				}),
			});
		}
		if (url.pathname === "/xrpc/app.bsky.actor.getProfile") {
			const actor = url.searchParams.get("actor") ?? "";
			const followers =
				options.appview?.followers?.[actor] ??
				(accounts.some((account) => account.did === actor) ? 12 : undefined);
			return followers === undefined
				? Response.json({ error: "InvalidRequest" }, { status: 400 })
				: Response.json({ did: actor, followersCount: followers });
		}
		return notFound();
	}

	const issuers = new Set(accounts.map((account) => account.issuer));
	const pdses = new Set(accounts.map((account) => account.pds));
	const json = (body: unknown, status = 200): Response =>
		Response.json(body, { status, headers: { "dpop-nonce": nonce } });
	const notFound = () => new Response("not found", { status: 404 });

	function issuerMetadata(issuer: string) {
		return {
			issuer,
			authorization_endpoint: `${issuer}/oauth/authorize`,
			token_endpoint: `${issuer}/oauth/token`,
			...(options.noRevocationEndpoint
				? {}
				: { revocation_endpoint: `${issuer}/oauth/revoke` }),
			pushed_authorization_request_endpoint: `${issuer}/oauth/par`,
			require_pushed_authorization_requests: true,
			response_types_supported: ["code"],
			grant_types_supported: ["authorization_code", "refresh_token"],
			code_challenge_methods_supported: ["S256"],
			token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
			token_endpoint_auth_signing_alg_values_supported: ["ES256"],
			scopes_supported: ["atproto", "transition:generic"],
			authorization_response_iss_parameter_supported: true,
			dpop_signing_alg_values_supported: ["ES256"],
			client_id_metadata_document_supported: true,
		};
	}

	async function formOf(request: Request): Promise<URLSearchParams> {
		return new URLSearchParams(await request.text());
	}

	async function handlePar(request: Request, url: URL): Promise<Response> {
		const dpop = await readProof(
			request.headers.get("dpop"),
			request.method,
			url,
			nonce,
		);
		if ("error" in dpop) {
			return json(
				{
					error:
						dpop.error === "nonce" ? "use_dpop_nonce" : "invalid_dpop_proof",
				},
				400,
			);
		}
		const params = await formOf(request);
		const clientAuth = params.has("client_assertion")
			? "private_key_jwt"
			: "none";
		calls.push({ method: "POST", url: url.href, clientAuth });
		const required = [
			"client_id",
			"redirect_uri",
			"state",
			"code_challenge",
			"scope",
		];
		const challengeOk = params.get("code_challenge_method") === "S256";
		if (required.some((name) => !params.get(name)) || !challengeOk) {
			return json({ error: "invalid_request" }, 400);
		}
		if (clientAuth === "private_key_jwt") {
			const [, payload] = (params.get("client_assertion") ?? "").split(".");
			const claims = JSON.parse(
				new TextDecoder().decode(b64urlToBytes(payload ?? "")),
			) as { iss?: string; aud?: string };
			if (claims.iss !== params.get("client_id") || claims.aud !== url.origin) {
				return json({ error: "invalid_client" }, 401);
			}
		}
		counter += 1;
		const requestUri = `urn:ietf:params:oauth:request_uri:req-${counter}`;
		pars.set(requestUri, {
			params,
			jkt: dpop.proof.jkt,
			issuer: url.origin,
		});
		return json({ request_uri: requestUri, expires_in: 60 }, 201);
	}

	async function handleToken(request: Request, url: URL): Promise<Response> {
		const dpop = await readProof(
			request.headers.get("dpop"),
			request.method,
			url,
			nonce,
		);
		if ("error" in dpop) {
			return json(
				{
					error:
						dpop.error === "nonce" ? "use_dpop_nonce" : "invalid_dpop_proof",
				},
				400,
			);
		}
		const params = await formOf(request);
		calls.push({
			method: "POST",
			url: url.href,
			clientAuth: params.has("client_assertion") ? "private_key_jwt" : "none",
		});
		if (params.get("grant_type") === "refresh_token") {
			if (options.refreshFailure) {
				return json(
					{ error: options.refreshFailure.error },
					options.refreshFailure.status,
				);
			}
			const presented = params.get("refresh_token") ?? "";
			const owner = refreshTokens.get(presented);
			refreshTokens.delete(presented);
			if (!owner) return json({ error: "invalid_grant" }, 400);
			counter += 1;
			const access = `fake-access-${counter}`;
			const refreshed = `fake-refresh-${counter}`;
			tokens.set(access, owner);
			refreshTokens.set(refreshed, owner);
			return json({
				access_token: access,
				refresh_token: refreshed,
				token_type: "DPoP",
				expires_in: 1800,
				sub: owner.did,
				scope: "atproto transition:generic",
			});
		}
		const entry = codes.get(params.get("code") ?? "");
		codes.delete(params.get("code") ?? "");
		if (params.get("grant_type") !== "authorization_code" || !entry) {
			return json({ error: "invalid_grant" }, 400);
		}
		const challenge = await sha256b64url(params.get("code_verifier") ?? "");
		if (
			challenge !== entry.params.get("code_challenge") ||
			dpop.proof.jkt !== entry.jkt ||
			params.get("redirect_uri") !== entry.params.get("redirect_uri") ||
			params.get("client_id") !== entry.params.get("client_id") ||
			entry.issuer !== url.origin
		) {
			return json({ error: "invalid_grant" }, 400);
		}
		counter += 1;
		const access = `fake-access-${counter}`;
		tokens.set(access, entry.account);
		refreshTokens.set(`fake-refresh-${counter}`, entry.account);
		return json({
			access_token: access,
			refresh_token: `fake-refresh-${counter}`,
			token_type: "DPoP",
			expires_in: 1800,
			sub: entry.account.did,
			scope: entry.params.get("scope"),
		});
	}

	async function handleRevoke(request: Request, url: URL): Promise<Response> {
		const dpop = await readProof(
			request.headers.get("dpop"),
			request.method,
			url,
			nonce,
		);
		if ("error" in dpop) {
			return json(
				{
					error:
						dpop.error === "nonce" ? "use_dpop_nonce" : "invalid_dpop_proof",
				},
				400,
			);
		}
		const params = await formOf(request);
		calls.push({
			method: "POST",
			url: url.href,
			clientAuth: params.has("client_assertion") ? "private_key_jwt" : "none",
		});
		if (options.revocationStatus) {
			return json({ error: "server_error" }, options.revocationStatus);
		}
		const token = params.get("token") ?? "";
		const owner = tokens.get(token) ?? refreshTokens.get(token);
		if (owner) {
			for (const [key, value] of tokens)
				if (value === owner) tokens.delete(key);
			for (const [key, value] of refreshTokens) {
				if (value === owner) refreshTokens.delete(key);
			}
		}
		return json({});
	}

	/** The DPoP and token checks every PDS call goes through; a failure is the response to send. */
	async function authenticate(
		request: Request,
		url: URL,
	): Promise<{ account: FakeAccount } | { response: Response }> {
		const authorization = request.headers.get("authorization") ?? "";
		const account = tokens.get(authorization.replace(/^DPoP /, ""));
		const dpop = await readProof(
			request.headers.get("dpop"),
			request.method,
			url,
			nonce,
		);
		if ("error" in dpop) {
			return {
				response: new Response("{}", {
					status: 401,
					headers: {
						"dpop-nonce": nonce,
						"www-authenticate": `DPoP error="${dpop.error === "nonce" ? "use_dpop_nonce" : "invalid_dpop_proof"}"`,
					},
				}),
			};
		}
		const bound =
			dpop.proof.payload.ath ===
			(await sha256b64url(authorization.replace(/^DPoP /, "")));
		if (!authorization.startsWith("DPoP ") || !account || !bound) {
			return {
				response: new Response(JSON.stringify({ error: "InvalidToken" }), {
					status: 401,
					headers: {
						"dpop-nonce": nonce,
						"www-authenticate": 'DPoP error="invalid_token"',
					},
				}),
			};
		}
		calls.push({ method: request.method, url: url.href });
		return { account };
	}

	async function handleProfile(request: Request, url: URL): Promise<Response> {
		const auth = await authenticate(request, url);
		if ("response" in auth) return auth.response;
		const { account } = auth;
		if (url.searchParams.get("actor") !== account.did) {
			return json({ error: "InvalidRequest" }, 400);
		}
		return json({
			did: account.did,
			handle: account.handle,
			...(account.displayName ? { displayName: account.displayName } : {}),
			followersCount: 12,
		});
	}

	async function handleServiceAuth(
		request: Request,
		url: URL,
	): Promise<Response> {
		const auth = await authenticate(request, url);
		if ("response" in auth) return auth.response;
		const aud = url.searchParams.get("aud");
		const lxm = url.searchParams.get("lxm");
		if (!aud || !lxm || !url.searchParams.get("exp")) {
			return json({ error: "InvalidRequest" }, 400);
		}
		counter += 1;
		const token = `service-token-${counter}`;
		serviceTokens.set(token, { iss: auth.account.did, aud, lxm });
		return json({ token });
	}

	async function handleCreateRecord(
		request: Request,
		url: URL,
	): Promise<Response> {
		const auth = await authenticate(request, url);
		if ("response" in auth) return auth.response;
		const body = (await request.json()) as {
			repo?: string;
			collection?: string;
			rkey?: string;
			record?: unknown;
		};
		if (
			body.repo !== auth.account.did ||
			body.collection !== "app.bsky.feed.post" ||
			!body.rkey ||
			!body.record
		) {
			return json({ error: "InvalidRequest" }, 400);
		}
		const uri = `at://${body.repo}/${body.collection}/${body.rkey}`;
		if (records.has(uri)) {
			return json(
				{ error: "InvalidRequest", message: "Record already exists" },
				400,
			);
		}
		records.set(uri, { rkey: body.rkey, value: body.record });
		if (lostAnswers > 0) {
			lostAnswers -= 1;
			throw new TypeError("fetch failed");
		}
		return json({ uri, cid: "bafyreifakecid" });
	}

	async function handleDeleteRecord(
		request: Request,
		url: URL,
	): Promise<Response> {
		const auth = await authenticate(request, url);
		if ("response" in auth) return auth.response;
		const body = (await request.json()) as {
			repo?: string;
			collection?: string;
			rkey?: string;
		};
		if (body.repo !== auth.account.did) {
			return json({ error: "InvalidRequest" }, 400);
		}
		const uri = `at://${body.repo}/${body.collection}/${body.rkey}`;
		if (!records.delete(uri)) {
			return json({ error: "RecordNotFound" }, 400);
		}
		return json({});
	}

	async function handleGetRecord(
		request: Request,
		url: URL,
	): Promise<Response> {
		const auth = await authenticate(request, url);
		if ("response" in auth) return auth.response;
		const uri = `at://${url.searchParams.get("repo")}/${url.searchParams.get("collection")}/${url.searchParams.get("rkey")}`;
		const found = records.get(uri);
		return found
			? json({ uri, cid: "bafyreifakecid", value: found.value })
			: json({ error: "RecordNotFound" }, 400);
	}

	const fakeFetch = (async (
		input: RequestInfo | URL,
		init?: RequestInit,
	): Promise<Response> => {
		const request = new Request(input, init);
		const url = new URL(request.url);

		if (url.origin === "https://cloudflare-dns.com") {
			const name = url.searchParams.get("name") ?? "";
			const account = accounts.find(
				(entry) => `_atproto.${entry.handle}` === name,
			);
			return Response.json(
				{
					Status: account ? 0 : 3,
					...(account
						? {
								Answer: [
									{
										name,
										type: 16,
										TTL: 60,
										data: `"did=${account.did}"`,
									},
								],
							}
						: {}),
				},
				{ headers: { "content-type": "application/dns-json" } },
			);
		}
		if (url.hostname === "plc.directory") {
			const account = accounts.find(
				(entry) => `/${entry.did}` === decodeURIComponent(url.pathname),
			);
			return account
				? Response.json({
						"@context": ["https://www.w3.org/ns/did/v1"],
						id: account.did,
						alsoKnownAs: [`at://${account.handle}`],
						service: [
							{
								id: "#atproto_pds",
								type: "AtprotoPersonalDataServer",
								serviceEndpoint: account.pds,
							},
						],
					})
				: notFound();
		}
		if (url.origin === "https://public.api.bsky.app") {
			return handleAppview(request, url);
		}
		if (url.pathname === "/.well-known/atproto-did") return notFound();
		if (url.pathname === "/.well-known/oauth-protected-resource") {
			if (!pdses.has(url.origin) && !issuers.has(url.origin)) return notFound();
			const issuer =
				accounts.find((entry) => entry.pds === url.origin)?.issuer ??
				url.origin;
			return Response.json({
				resource: url.origin,
				authorization_servers: [issuer],
			});
		}
		if (url.pathname === "/.well-known/oauth-authorization-server") {
			return issuers.has(url.origin)
				? Response.json(issuerMetadata(url.origin))
				: notFound();
		}
		if (issuers.has(url.origin) && request.method === "POST") {
			if (url.pathname === "/oauth/par") return handlePar(request, url);
			if (url.pathname === "/oauth/token") return handleToken(request, url);
			if (url.pathname === "/oauth/revoke") return handleRevoke(request, url);
		}
		if (pdses.has(url.origin)) {
			if (url.pathname === "/xrpc/app.bsky.actor.getProfile") {
				return handleProfile(request, url);
			}
			if (url.pathname === "/xrpc/com.atproto.server.getServiceAuth") {
				return handleServiceAuth(request, url);
			}
			if (url.pathname === "/xrpc/com.atproto.repo.createRecord") {
				return handleCreateRecord(request, url);
			}
			if (url.pathname === "/xrpc/com.atproto.repo.deleteRecord") {
				return handleDeleteRecord(request, url);
			}
			if (url.pathname === "/xrpc/com.atproto.repo.getRecord") {
				return handleGetRecord(request, url);
			}
		}
		const videoAnswer = await video.handle(request, url);
		if (videoAnswer) return videoAnswer;
		return notFound();
	}) as typeof fetch;

	return {
		fetch: fakeFetch,
		calls,
		records,
		video,
		appview,
		parOf: (authorizeUrl) =>
			pars.get(new URL(authorizeUrl).searchParams.get("request_uri") ?? "")
				?.params,
		approve: async (authorizeUrl, account) => {
			const url = new URL(authorizeUrl);
			const entry = pars.get(url.searchParams.get("request_uri") ?? "");
			if (!entry) throw new Error("Unknown request_uri.");
			const hint = entry.params.get("login_hint");
			const chosen =
				account ??
				accounts.find(
					(candidate) =>
						candidate.issuer === entry.issuer &&
						(hint === null || candidate.handle === hint),
				);
			if (!chosen) throw new Error("No account to sign in.");
			counter += 1;
			const code = `fake-code-${counter}`;
			codes.set(code, { ...entry, account: chosen });
			return new URLSearchParams({
				code,
				state: entry.params.get("state") ?? "",
				iss: entry.issuer,
			});
		},
	};
}
