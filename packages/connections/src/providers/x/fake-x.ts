import { AUTH_URL, REVOKE_URL, TOKEN_URL, USERS_ME_URL } from "./x-api";

export type FakeXAccount = { id: string; name: string; username: string };

export const FAKE_X_ACCOUNT_1: FakeXAccount = {
	id: "1000000000000000001",
	name: "First Account",
	username: "firstaccount",
};
export const FAKE_X_ACCOUNT_2: FakeXAccount = {
	id: "1000000000000000002",
	name: "Second Account",
	username: "secondaccount",
};

export const FAKE_CLIENT_ID = "fake-x-client-id";
export const FAKE_CLIENT_SECRET = "fake-x-client-secret";
export const FAKE_EXPIRES_IN = 7200;
const GRANTED_SCOPES =
	"tweet.read tweet.write users.read media.write offline.access";

export type FakeXOptions = {
	/** Leave `refresh_token` out of the code exchange answer. */
	noRefreshToken?: boolean;
	/** The account of any access token the fake did not issue (a stored credential of a test). */
	otherTokens?: FakeXAccount;
	/** Refresh tokens the fake already knows (a stored credential of a test) -> their account. */
	refreshTokens?: Record<string, FakeXAccount>;
	/** Answer every token call with this status and error. */
	tokenFailure?: { status: number; error?: string };
	/** Answer the `users/me` call with this status. */
	usersMeStatus?: number;
	/** Answer the revoke call with this status and error. */
	revokeFailure?: { status: number; error?: string };
	/** Answer the `users/me` call with a redirect. */
	usersMeRedirect?: boolean;
};

export type FakeXCall = {
	url: string;
	method: string;
	authorization: string | null;
	body: URLSearchParams | null;
};

export type FakeX = {
	fetch: typeof fetch;
	calls: FakeXCall[];
	/** The sign-in of `account` on X: the callback parameters, with a fresh code. */
	approve(account: FakeXAccount): URLSearchParams;
	/** The `state` of an X authorize URL. */
	stateOf(location: string): string;
	/** Refresh tokens that can still be used. */
	liveRefreshTokens(): string[];
};

const BASIC = `Basic ${btoa(`${FAKE_CLIENT_ID}:${FAKE_CLIENT_SECRET}`)}`;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

/** A scripted X: authorize URL, token (code and refresh grants, a refresh token works once), `users/me` and revoke. No network. */
export function createFakeX(options: FakeXOptions = {}): FakeX {
	const calls: FakeXCall[] = [];
	const codes = new Map<string, FakeXAccount>();
	const accessTokens = new Map<string, FakeXAccount>();
	const refreshTokens = new Map<string, FakeXAccount>(
		Object.entries(options.refreshTokens ?? {}),
	);
	let counter = 0;

	function issue(account: FakeXAccount, withRefresh: boolean) {
		counter += 1;
		const access = `fake-access-token-${counter}`;
		accessTokens.set(access, account);
		let refresh: string | undefined;
		if (withRefresh) {
			refresh = `fake-refresh-token-${counter}`;
			refreshTokens.set(refresh, account);
		}
		return {
			token_type: "bearer",
			access_token: access,
			expires_in: FAKE_EXPIRES_IN,
			scope: GRANTED_SCOPES,
			...(refresh ? { refresh_token: refresh } : {}),
		};
	}

	function token(body: URLSearchParams, authorization: string | null) {
		if (options.tokenFailure) {
			return json(
				{ error: options.tokenFailure.error ?? "server_error" },
				options.tokenFailure.status,
			);
		}
		if (authorization !== BASIC) return json({ error: "invalid_client" }, 401);
		const grant = body.get("grant_type");
		if (grant === "authorization_code") {
			const account = codes.get(body.get("code") ?? "");
			if (!account || !body.get("code_verifier")) {
				return json({ error: "invalid_grant" }, 400);
			}
			codes.delete(body.get("code") ?? "");
			return json(issue(account, !options.noRefreshToken));
		}
		if (grant === "refresh_token") {
			const used = body.get("refresh_token") ?? "";
			const account = refreshTokens.get(used);
			if (!account) return json({ error: "invalid_grant" }, 400);
			refreshTokens.delete(used);
			return json(issue(account, true));
		}
		return json({ error: "unsupported_grant_type" }, 400);
	}

	const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const url = request.url.split("?")[0] ?? request.url;
		const authorization = request.headers.get("authorization");
		const body =
			request.method === "POST"
				? new URLSearchParams(await request.text())
				: null;
		calls.push({ url, method: request.method, authorization, body });
		if (url === TOKEN_URL && body) return token(body, authorization);
		if (url === USERS_ME_URL) {
			if (options.usersMeRedirect) {
				return new Response(null, {
					status: 302,
					headers: { location: "https://evil.example/" },
				});
			}
			if (options.usersMeStatus) return json({}, options.usersMeStatus);
			const account =
				accessTokens.get(authorization?.replace(/^Bearer /, "") ?? "") ??
				options.otherTokens;
			if (!account) return json({ title: "Unauthorized" }, 401);
			return json({ data: account });
		}
		if (url === REVOKE_URL && body) {
			if (options.revokeFailure) {
				return json(
					{ error: options.revokeFailure.error ?? "server_error" },
					options.revokeFailure.status,
				);
			}
			if (authorization !== BASIC)
				return json({ error: "invalid_client" }, 401);
			refreshTokens.delete(body.get("token") ?? "");
			return json({ revoked: true });
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;

	return {
		fetch: fakeFetch,
		calls,
		approve(account) {
			counter += 1;
			const code = `fake-code-${counter}`;
			codes.set(code, account);
			return new URLSearchParams({ code });
		},
		stateOf(location) {
			const url = new URL(location);
			if (`${url.origin}${url.pathname}` !== AUTH_URL) {
				throw new Error("Not an X authorize URL.");
			}
			return url.searchParams.get("state") ?? "";
		},
		liveRefreshTokens: () => [...refreshTokens.keys()],
	};
}
