import {
	AUTH_URL,
	CREATOR_INFO_URL,
	REVOKE_URL,
	TOKEN_URL,
	USER_INFO_URL,
} from "./tiktok-api";

export type FakeTikTokAccount = {
	openId: string;
	displayName: string;
	username: string;
};

export const FAKE_TIKTOK_ACCOUNT_1: FakeTikTokAccount = {
	openId: "open-id-0001",
	displayName: "First Creator",
	username: "firstcreator",
};
export const FAKE_TIKTOK_ACCOUNT_2: FakeTikTokAccount = {
	openId: "open-id-0002",
	displayName: "Second Creator",
	username: "secondcreator",
};

export const FAKE_CLIENT_KEY = "fake-tiktok-client-key";
export const FAKE_CLIENT_SECRET = "fake-tiktok-client-secret";
export const FAKE_EXPIRES_IN = 7200;
export const FAKE_REFRESH_EXPIRES_IN = 15_552_000;
const GRANTED_SCOPES =
	"user.info.basic,user.info.stats,video.publish,video.list";

export type FakeTikTokOptions = {
	/** The account of any access token the fake did not issue (a stored credential of a test). */
	otherTokens?: FakeTikTokAccount;
	/** Refresh tokens the fake already knows (a stored credential of a test) -> their account. */
	refreshTokens?: Record<string, FakeTikTokAccount>;
	/** `refresh_expires_in` of every token answer. Default 180 days. */
	refreshExpiresIn?: number;
	/** Answer every token call with this status and error. */
	tokenFailure?: { status: number; error?: string };
	/** Answer the user info call with this status. */
	userInfoStatus?: number;
	/** Answer the creator info call with this status and API error code. */
	creatorInfoFailure?: { status: number; code?: string };
	/** Fields of the creator info answer to replace (privacy options, disabled switches, maximum length, nickname). */
	creatorInfo?: Record<string, unknown>;
	/** Answer the revoke call with this status and error. */
	revokeFailure?: { status: number; error?: string };
	/** Answer the user info call with a redirect. */
	userInfoRedirect?: boolean;
};

export type FakeTikTokCall = {
	url: string;
	search: string;
	method: string;
	authorization: string | null;
	body: URLSearchParams | null;
};

export type FakeTikTok = {
	fetch: typeof fetch;
	calls: FakeTikTokCall[];
	/** The sign-in of `account` on TikTok: the callback parameters, with a fresh code. */
	approve(account: FakeTikTokAccount): URLSearchParams;
	/** The `state` of a TikTok authorize URL. */
	stateOf(location: string): string;
	/** Refresh tokens that can still be used. */
	liveRefreshTokens(): string[];
};

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

const OK = { code: "ok", message: "", log_id: "log-1" };

/**
 * A scripted TikTok: authorize URL, token (code and refresh grants, a refresh token works once), user info, creator info
 * and revoke. No network.
 */
export function createFakeTikTok(options: FakeTikTokOptions = {}): FakeTikTok {
	const calls: FakeTikTokCall[] = [];
	const codes = new Map<string, FakeTikTokAccount>();
	const accessTokens = new Map<string, FakeTikTokAccount>();
	const refreshTokens = new Map<string, FakeTikTokAccount>(
		Object.entries(options.refreshTokens ?? {}),
	);
	let counter = 0;

	function issue(account: FakeTikTokAccount) {
		counter += 1;
		const access = `fake-access-token-${counter}`;
		const refresh = `fake-refresh-token-${counter}`;
		accessTokens.set(access, account);
		refreshTokens.set(refresh, account);
		return {
			open_id: account.openId,
			scope: GRANTED_SCOPES,
			access_token: access,
			expires_in: FAKE_EXPIRES_IN,
			refresh_token: refresh,
			refresh_expires_in: options.refreshExpiresIn ?? FAKE_REFRESH_EXPIRES_IN,
			token_type: "Bearer",
		};
	}

	function token(body: URLSearchParams) {
		if (options.tokenFailure) {
			return json(
				{ error: options.tokenFailure.error ?? "server_error" },
				options.tokenFailure.status,
			);
		}
		if (
			body.get("client_key") !== FAKE_CLIENT_KEY ||
			body.get("client_secret") !== FAKE_CLIENT_SECRET
		) {
			return json({ error: "invalid_client" }, 401);
		}
		const grant = body.get("grant_type");
		if (grant === "authorization_code") {
			const account = codes.get(body.get("code") ?? "");
			if (!account) return json({ error: "invalid_grant" }, 400);
			codes.delete(body.get("code") ?? "");
			return json(issue(account));
		}
		if (grant === "refresh_token") {
			const used = body.get("refresh_token") ?? "";
			const account = refreshTokens.get(used);
			if (!account) return json({ error: "invalid_grant" }, 400);
			refreshTokens.delete(used);
			return json(issue(account));
		}
		return json({ error: "unsupported_grant_type" }, 400);
	}

	function accountOf(authorization: string | null) {
		return (
			accessTokens.get(authorization?.replace(/^Bearer /, "") ?? "") ??
			options.otherTokens
		);
	}

	const invalidToken = () =>
		json({ data: {}, error: { ...OK, code: "access_token_invalid" } }, 401);

	const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const [url = request.url, search = ""] = request.url.split("?");
		const authorization = request.headers.get("authorization");
		const text = request.method === "POST" ? await request.text() : "";
		const isForm = request.headers
			.get("content-type")
			?.startsWith("application/x-www-form-urlencoded");
		const body = isForm ? new URLSearchParams(text) : null;
		calls.push({ url, search, method: request.method, authorization, body });
		if (url === TOKEN_URL && body) return token(body);
		if (url === USER_INFO_URL) {
			if (options.userInfoRedirect) {
				return new Response(null, {
					status: 302,
					headers: { location: "https://evil.example/" },
				});
			}
			if (options.userInfoStatus) return json({}, options.userInfoStatus);
			const account = accountOf(authorization);
			if (!account) return invalidToken();
			return json({
				data: {
					user: { open_id: account.openId, display_name: account.displayName },
				},
				error: OK,
			});
		}
		if (url === CREATOR_INFO_URL) {
			const failure = options.creatorInfoFailure;
			if (failure) {
				return json(
					{
						data: {},
						error: { ...OK, code: failure.code ?? "internal_error" },
					},
					failure.status,
				);
			}
			const account = accountOf(authorization);
			if (!account) return invalidToken();
			return json({
				data: {
					creator_username: account.username,
					creator_nickname: account.displayName,
					privacy_level_options: [
						"PUBLIC_TO_EVERYONE",
						"MUTUAL_FOLLOW_FRIENDS",
						"SELF_ONLY",
					],
					comment_disabled: false,
					duet_disabled: false,
					stitch_disabled: false,
					max_video_post_duration_sec: 600,
					...options.creatorInfo,
				},
				error: OK,
			});
		}
		if (url === REVOKE_URL && body) {
			if (options.revokeFailure) {
				return json(
					{ error: options.revokeFailure.error ?? "server_error" },
					options.revokeFailure.status,
				);
			}
			if (
				body.get("client_key") !== FAKE_CLIENT_KEY ||
				body.get("client_secret") !== FAKE_CLIENT_SECRET
			) {
				return json({ error: "invalid_client" }, 401);
			}
			accessTokens.delete(body.get("token") ?? "");
			return json({});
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
				throw new Error("Not a TikTok authorize URL.");
			}
			return url.searchParams.get("state") ?? "";
		},
		liveRefreshTokens: () => [...refreshTokens.keys()],
	};
}
