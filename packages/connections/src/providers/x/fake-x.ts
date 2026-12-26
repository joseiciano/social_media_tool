import { MEDIA_UPLOAD_URL, type ProcessingInfo } from "./media-upload";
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
	/** The media upload and post create calls. */
	media?: FakeXMedia;
	/** The post and account reads, and the post delete. */
	reads?: FakeXReads;
};

export type FakePublicMetrics = {
	impression_count?: number;
	like_count?: number;
	reply_count?: number;
	retweet_count?: number;
	quote_count?: number;
};

export type FakeXReads = {
	/** Post id -> counts. With no map every asked id is returned with `DEFAULT_PUBLIC_METRICS`; with one only the listed ids are. */
	posts?: Record<string, FakePublicMetrics>;
	/** Answer the posts lookup with this status and error body. */
	postsStatus?: number;
	/** The account's `followers_count` (default 12), or `null` to leave `public_metrics` out. */
	followers?: number | null;
	/** Answer the user lookup with this status. */
	userStatus?: number;
	/** Answer the delete with this status, or lose the answer. */
	deleteStatus?: number;
	deleteNetworkError?: boolean;
};

export const DEFAULT_PUBLIC_METRICS: Required<FakePublicMetrics> = {
	impression_count: 100,
	like_count: 10,
	reply_count: 2,
	retweet_count: 3,
	quote_count: 1,
};

export const FAKE_MEDIA_ID = "3_1900000000000000001";
export const FAKE_POST_ID = "1900000000000000009";

export type FakeXMedia = {
	/** Answer of finalize: processing info, or `null` for none. Default: pending, check after 1 s. */
	finalizeInfo?: ProcessingInfo | null;
	/** Answers of the status calls in order; the last one repeats. Default: succeeded. */
	statuses?: ProcessingInfo[];
	/** Status code for initialize, finalize or the status call. */
	initializeStatus?: number;
	finalizeStatus?: number;
	statusStatus?: number;
	/** segment index -> status; the segment fails this many times (default once) before it is accepted. */
	appendFailures?: Record<number, { status: number; times?: number }>;
	/** Answer of the post create with this status (not 201), or a lost answer. */
	postStatus?: number;
	postNetworkError?: boolean;
	/** Answer the post create with this raw 201 body. */
	postBody?: string;
};

export type FakeXCall = {
	url: string;
	method: string;
	authorization: string | null;
	body: URLSearchParams | null;
	/** The JSON body of a media initialize or post create. */
	json: unknown;
	/** The query string, with the leading `?` or empty. */
	search: string;
	/** The segment of an append call. */
	segment: { index: number; bytes: Uint8Array } | null;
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

const POST_URL = "https://api.x.com/2/tweets";
const USERS_URL_PREFIX = "https://api.x.com/2/users/";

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

	const appendAttempts = new Map<number, number>();
	let statusCalls = 0;

	function mediaAnswer(
		request: Request,
		url: string,
		media: FakeXMedia,
		segment: FakeXCall["segment"],
	): Response {
		if (url === `${MEDIA_UPLOAD_URL}/initialize`) {
			if (media.initializeStatus) return json({}, media.initializeStatus);
			return json({ data: { id: FAKE_MEDIA_ID, expires_after_secs: 86400 } });
		}
		if (url === `${MEDIA_UPLOAD_URL}/${FAKE_MEDIA_ID}/append` && segment) {
			const planned = media.appendFailures?.[segment.index];
			const seen = appendAttempts.get(segment.index) ?? 0;
			appendAttempts.set(segment.index, seen + 1);
			if (planned && seen < (planned.times ?? 1)) {
				return json({}, planned.status);
			}
			return json({ data: { expires_at: 1900000000 } });
		}
		if (url === `${MEDIA_UPLOAD_URL}/${FAKE_MEDIA_ID}/finalize`) {
			if (media.finalizeStatus) return json({}, media.finalizeStatus);
			const info =
				media.finalizeInfo === undefined
					? { state: "pending", check_after_secs: 1 }
					: media.finalizeInfo;
			return json({
				data: { id: FAKE_MEDIA_ID, ...(info ? { processing_info: info } : {}) },
			});
		}
		if (url === MEDIA_UPLOAD_URL && request.method === "GET") {
			if (media.statusStatus) return json({}, media.statusStatus);
			const list = media.statuses ?? [{ state: "succeeded" }];
			const info = list[Math.min(statusCalls, list.length - 1)];
			statusCalls += 1;
			return json({ data: { id: FAKE_MEDIA_ID, processing_info: info } });
		}
		return new Response("not found", { status: 404 });
	}

	function readAnswer(
		request: Request,
		url: string,
		reads: FakeXReads,
	): Response {
		if (url === POST_URL) {
			if (reads.postsStatus)
				return json({ title: "Failed" }, reads.postsStatus);
			const asked = (new URL(request.url).searchParams.get("ids") ?? "")
				.split(",")
				.filter(Boolean);
			const data = asked.flatMap((id) => {
				const counts = reads.posts ? reads.posts[id] : DEFAULT_PUBLIC_METRICS;
				return counts ? [{ id, text: "", public_metrics: counts }] : [];
			});
			return json(data.length > 0 ? { data } : { meta: { result_count: 0 } });
		}
		if (url.startsWith(`${POST_URL}/`) && request.method === "DELETE") {
			if (reads.deleteNetworkError) throw new TypeError("network down");
			if (reads.deleteStatus) return json({}, reads.deleteStatus);
			return json({ data: { deleted: true } });
		}
		if (url.startsWith(USERS_URL_PREFIX) && url !== USERS_ME_URL) {
			if (reads.userStatus) return json({}, reads.userStatus);
			const followers = reads.followers === undefined ? 12 : reads.followers;
			return json({
				data: {
					id: url.slice(USERS_URL_PREFIX.length),
					...(followers === null
						? {}
						: { public_metrics: { followers_count: followers } }),
				},
			});
		}
		return new Response("not found", { status: 404 });
	}

	const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const url = request.url.split("?")[0] ?? request.url;
		const authorization = request.headers.get("authorization");
		const media = options.media ?? {};
		const isMedia = url.startsWith(MEDIA_UPLOAD_URL);
		const isPost = url === POST_URL && request.method === "POST";
		let body: URLSearchParams | null = null;
		let jsonBody: unknown = null;
		let segment: FakeXCall["segment"] = null;
		const type = request.headers.get("content-type") ?? "";
		if (request.method === "POST" && type.startsWith("multipart/form-data")) {
			const form = await request.formData();
			const file = form.get("media");
			segment = {
				index: Number(form.get("segment_index")),
				bytes:
					file instanceof Blob
						? new Uint8Array(await file.arrayBuffer())
						: new Uint8Array(),
			};
		} else if (
			request.method === "POST" &&
			type.startsWith("application/json")
		) {
			jsonBody = await request.json();
		} else if (request.method === "POST") {
			body = new URLSearchParams(await request.text());
		}
		calls.push({
			url,
			method: request.method,
			authorization,
			body,
			json: jsonBody,
			search: new URL(request.url).search,
			segment,
		});
		const reads = options.reads ?? {};
		const isRead =
			(url === POST_URL && request.method === "GET") ||
			url.startsWith(`${POST_URL}/`) ||
			(url.startsWith(USERS_URL_PREFIX) && url !== USERS_ME_URL);
		if (isMedia || isPost || isRead) {
			if (!authorization?.startsWith("Bearer ")) {
				return json({ title: "Unauthorized" }, 401);
			}
		}
		if (isRead) return readAnswer(request, url, reads);
		if (isMedia) return mediaAnswer(request, url, media, segment);
		if (isPost) {
			if (media.postNetworkError) throw new TypeError("network down");
			if (media.postBody !== undefined) {
				return new Response(media.postBody, { status: 201 });
			}
			if (media.postStatus) return json({ title: "Failed" }, media.postStatus);
			return json({ data: { id: FAKE_POST_ID, text: "" } }, 201);
		}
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
