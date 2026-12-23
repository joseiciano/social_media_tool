import { API_URL, TOKEN_URL } from "./buffer-api";
import type { BufferChannelRecord } from "./channels";
import { challengeOf } from "./oauth";

export const FAKE_BUFFER_CLIENT_ID = "fake-buffer-client-id";
export const FAKE_BUFFER_CLIENT_SECRET = "fake-buffer-client-secret";
export const FAKE_BUFFER_ACCOUNT_ID = "buffer-account-1";
export const FAKE_EXPIRES_IN = 3600;
const GRANTED_SCOPES = "account:read posts:read posts:write offline_access";

export type FakeBufferOrganization = {
	id: string;
	name: string;
	channelCount?: number;
	limits?: { channels: number };
};

export const ORGANIZATION_1: FakeBufferOrganization = {
	id: "org-1",
	name: "First Organization",
	channelCount: 2,
	limits: { channels: 3 },
};
export const ORGANIZATION_2: FakeBufferOrganization = {
	id: "org-2",
	name: "Second Organization",
	channelCount: 0,
	limits: { channels: 10 },
};

/** The channels the fake lists for an organization with no script: one X and one YouTube channel. */
export const DEFAULT_CHANNELS: BufferChannelRecord[] = [
	{
		id: "buffer-channel-x",
		name: "firstaccount",
		displayName: "First Account",
		service: "twitter",
		serviceId: "x-user-1",
		isLocked: false,
		isDisconnected: false,
		type: "profile",
	},
	{
		id: "buffer-channel-youtube",
		name: "firstchannel",
		displayName: "First Channel",
		service: "youtube",
		serviceId: "UC-first",
		isLocked: false,
		isDisconnected: false,
		type: "channel",
	},
];

export const FAKE_BUFFER_POST_ID = "buffer-post-1";
export const FAKE_BUFFER_POST_LINK = "https://x.com/firstaccount/status/1";

/** What `Post` answers for one poll. */
export type FakePostAnswer = {
	status: string;
	externalLink?: string | null;
	error?: { message: string } | null;
	/** Answer `post: null`. */
	missing?: boolean;
};

export type FakeBufferOptions = {
	/** `createPost` answers this mutation error member instead of success. */
	createError?: { typename: string; message: string };
	/** The id `createPost` returns (default `FAKE_BUFFER_POST_ID`). */
	createdPostId?: string;
	/** The answers of the `Post` polls in order; the last one repeats. Default: one `sent` answer. */
	postAnswers?: FakePostAnswer[];
	/** `deletePost` answers this mutation error member instead of success. */
	deleteError?: { typename: string; message: string };
	/** The channels `Channels` returns, by organization id. An organization not listed gets `DEFAULT_CHANNELS`. */
	channels?: Record<string, BufferChannelRecord[]>;
	/** The organizations of the account (default: one). */
	organizations?: FakeBufferOrganization[];
	/** Leave `refresh_token` out of token answers. */
	noRefreshToken?: boolean;
	/** Answer every token call with this status and error code. */
	tokenFailure?: { status: number; error?: string };
	/** Answer every API call with this HTTP status (and these headers). */
	apiStatus?: { status: number; headers?: Record<string, string> };
	/** Answer every API call with this GraphQL `errors` body. */
	apiErrors?: Array<{ message: string; extensions?: Record<string, unknown> }>;
	/** Answer the token call with a redirect. */
	tokenRedirect?: boolean;
	/** Refresh tokens the fake already knows (a stored credential of a test). */
	knownRefreshTokens?: string[];
	/** Access tokens the fake already knows. */
	knownAccessTokens?: string[];
};

export type FakeBufferCall = {
	url: string;
	method: string;
	authorization: string | null;
	form: URLSearchParams | null;
	operation: string | null;
	variables: Record<string, unknown> | null;
};

export type FakeBuffer = {
	fetch: typeof fetch;
	calls: FakeBufferCall[];
	/** The sign-in of the user at Buffer: the callback parameters for the `location` of `startAuthorization`. */
	approve(location: string): URLSearchParams;
	/** The `state` of a Buffer authorize URL. */
	stateOf(location: string): string;
	/** Refresh tokens that can still be used. */
	liveRefreshTokens(): string[];
	/** Number of refresh calls answered with a new token. */
	refreshCount(): number;
	/** True when the grant was revoked by a reused refresh token. */
	grantRevoked(): boolean;
};

const json = (body: unknown, status = 200, headers?: Record<string, string>) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});

/**
 * A scripted Buffer for tests: the token endpoint (PKCE checked, refresh tokens single-use, a reused one revokes the
 * whole grant) and the GraphQL endpoint (answers by operation name). Nothing here calls the network.
 */
export function createFakeBuffer(options: FakeBufferOptions = {}): FakeBuffer {
	const organizations = options.organizations ?? [ORGANIZATION_1];
	const calls: FakeBufferCall[] = [];
	const codes = new Map<string, string>();
	const accessTokens = new Set<string>(options.knownAccessTokens ?? []);
	const liveRefresh = new Set<string>(options.knownRefreshTokens ?? []);
	const spentRefresh = new Set<string>();
	let counter = 0;
	let polls = 0;
	let refreshes = 0;
	let revoked = false;

	const issue = () => {
		counter += 1;
		const access = `fake-access-${counter}`;
		const refresh = `fake-refresh-${counter}`;
		accessTokens.add(access);
		if (!options.noRefreshToken) liveRefresh.add(refresh);
		return {
			access_token: access,
			...(options.noRefreshToken ? {} : { refresh_token: refresh }),
			token_type: "Bearer",
			expires_in: FAKE_EXPIRES_IN,
			scope: GRANTED_SCOPES,
		};
	};

	const tokenCall = async (form: URLSearchParams): Promise<Response> => {
		if (options.tokenRedirect) {
			return new Response(null, {
				status: 302,
				headers: { location: "https://elsewhere.invalid/" },
			});
		}
		if (options.tokenFailure) {
			return json(
				{ error: options.tokenFailure.error ?? "invalid_request" },
				options.tokenFailure.status,
			);
		}
		if (
			form.get("client_id") !== FAKE_BUFFER_CLIENT_ID ||
			form.get("client_secret") !== FAKE_BUFFER_CLIENT_SECRET
		) {
			return json({ error: "invalid_client" }, 401);
		}
		const grant = form.get("grant_type");
		if (grant === "authorization_code") {
			const code = form.get("code") ?? "";
			const challenge = codes.get(code);
			codes.delete(code);
			if (
				!challenge ||
				challenge !== (await challengeOf(form.get("code_verifier") ?? ""))
			) {
				return json({ error: "invalid_grant" }, 400);
			}
			return json(issue());
		}
		if (grant === "refresh_token") {
			const token = form.get("refresh_token") ?? "";
			if (revoked || spentRefresh.has(token)) {
				revoked = true;
				liveRefresh.clear();
				accessTokens.clear();
				return json({ error: "invalid_grant" }, 400);
			}
			if (!liveRefresh.has(token)) return json({ error: "invalid_grant" }, 400);
			liveRefresh.delete(token);
			spentRefresh.add(token);
			refreshes += 1;
			return json(issue());
		}
		return json({ error: "unsupported_grant_type" }, 400);
	};

	const apiCall = (
		authorization: string | null,
		operation: string | null,
		variables: Record<string, unknown> | null,
	): Response => {
		if (options.apiStatus) {
			return json(
				{ errors: [{ message: "scripted" }] },
				options.apiStatus.status,
				options.apiStatus.headers,
			);
		}
		if (options.apiErrors)
			return json({ data: null, errors: options.apiErrors });
		const token = authorization?.replace(/^Bearer /, "") ?? "";
		if (!accessTokens.has(token)) {
			return json({
				data: null,
				errors: [
					{ message: "Not authorized", extensions: { code: "UNAUTHORIZED" } },
				],
			});
		}
		if (operation === "Account") {
			return json({
				data: {
					account: {
						id: FAKE_BUFFER_ACCOUNT_ID,
						organizations: organizations.map((entry) => ({
							id: entry.id,
							name: entry.name,
							channelCount: entry.channelCount ?? 0,
							limits: entry.limits ?? { channels: 3 },
						})),
					},
				},
			});
		}
		if (operation === "PlanLimits") {
			return json({
				data: {
					account: {
						organizations: organizations.map((entry) => ({
							id: entry.id,
							limits: entry.limits ?? { channels: 3 },
						})),
					},
				},
			});
		}
		if (operation === "Channels") {
			const organizationId = variables?.organizationId;
			if (typeof organizationId !== "string") {
				return json({
					data: null,
					errors: [
						{
							message: "Missing organization",
							extensions: { code: "BAD_USER_INPUT" },
						},
					],
				});
			}
			return json({
				data: {
					channels: options.channels?.[organizationId] ?? DEFAULT_CHANNELS,
				},
			});
		}
		if (operation === "CreatePost") {
			if (options.createError) {
				return json({
					data: {
						createPost: {
							__typename: options.createError.typename,
							message: options.createError.message,
						},
					},
				});
			}
			return json({
				data: {
					createPost: {
						__typename: "PostActionSuccess",
						post: {
							id: options.createdPostId ?? FAKE_BUFFER_POST_ID,
							status: "sending",
						},
					},
				},
			});
		}
		if (operation === "DeletePost") {
			if (options.deleteError) {
				return json({
					data: {
						deletePost: {
							__typename: options.deleteError.typename,
							message: options.deleteError.message,
						},
					},
				});
			}
			return json({
				data: { deletePost: { __typename: "DeletePostSuccess" } },
			});
		}
		if (operation === "Post") {
			const answers: FakePostAnswer[] = options.postAnswers ?? [
				{ status: "sent", externalLink: FAKE_BUFFER_POST_LINK },
			];
			const answer = answers[Math.min(polls, answers.length - 1)];
			polls += 1;
			if (!answer || answer.missing) return json({ data: { post: null } });
			return json({
				data: {
					post: {
						id:
							variables?.input &&
							typeof variables.input === "object" &&
							"id" in variables.input
								? variables.input.id
								: null,
						status: answer.status,
						sentAt: answer.status === "sent" ? "2026-12-14T10:00:00Z" : null,
						externalLink: answer.externalLink ?? null,
						error: answer.error ?? null,
					},
				},
			});
		}
		return json({
			data: null,
			errors: [
				{ message: "Unknown operation", extensions: { code: "NOT_FOUND" } },
			],
		});
	};

	const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const text = request.method === "POST" ? await request.clone().text() : "";
		const isToken = request.url === TOKEN_URL;
		const form = isToken ? new URLSearchParams(text) : null;
		let operation: string | null = null;
		let variables: Record<string, unknown> | null = null;
		if (new URL(request.url).href === new URL(API_URL).href && text) {
			const body: unknown = JSON.parse(text);
			operation =
				typeof body === "object" &&
				body !== null &&
				"operationName" in body &&
				typeof body.operationName === "string"
					? body.operationName
					: null;
			if (
				typeof body === "object" &&
				body !== null &&
				"variables" in body &&
				typeof body.variables === "object" &&
				body.variables !== null
			) {
				variables = Object.fromEntries(Object.entries(body.variables));
			}
		}
		calls.push({
			url: request.url,
			method: request.method,
			authorization: request.headers.get("authorization"),
			form,
			operation,
			variables,
		});
		if (form) return tokenCall(form);
		if (new URL(request.url).href === new URL(API_URL).href) {
			return apiCall(
				request.headers.get("authorization"),
				operation,
				variables,
			);
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;

	return {
		fetch: fakeFetch,
		calls,
		approve(location) {
			const url = new URL(location);
			const challenge = url.searchParams.get("code_challenge");
			if (!challenge) throw new Error("The authorize URL has no challenge.");
			counter += 1;
			const code = `fake-code-${counter}`;
			codes.set(code, challenge);
			return new URLSearchParams({
				code,
				state: url.searchParams.get("state") ?? "",
			});
		},
		stateOf: (location) => new URL(location).searchParams.get("state") ?? "",
		liveRefreshTokens: () => [...liveRefresh],
		refreshCount: () => refreshes,
		grantRevoked: () => revoked,
	};
}
