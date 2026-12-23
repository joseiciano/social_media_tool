import {
	AUTH_URL,
	CREATOR_INFO_URL,
	INIT_URL,
	REVOKE_URL,
	STATUS_URL,
	TOKEN_URL,
	USER_INFO_URL,
	VIDEO_QUERY_URL,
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

export const FAKE_PUBLISH_ID = "v_pub_file~v2-1.7000000000000000001";
export const FAKE_UPLOAD_TOKEN = "fake-upload-token-secret";
export const FAKE_UPLOAD_URL = `https://open-upload.tiktokapis.com/video/?upload_id=fake-upload-1&upload_token=${FAKE_UPLOAD_TOKEN}`;

export type FakeTikTokPublishOptions = {
	/** Answer the init call with this status and API error code. */
	initFailure?: { status: number; code?: string };
	/** Throw a network error on the init call. */
	initNetworkError?: boolean;
	/** The `upload_url` of the init answer. */
	uploadUrl?: string;
	/** Statuses of chunk uploads, by chunk number: each call takes the next one (a number is an answer status), then the chunk is stored. */
	chunkStatuses?: Record<number, number[]>;
	/** Answers of the status calls in order; the last one repeats. Default: one `PUBLISH_COMPLETE`. */
	statuses?: Array<{ status: string; fail_reason?: string }>;
	/** Raw JSON text put in the complete status answer as `publicaly_available_post_id` (for ids above 2^53). */
	publicIdsRaw?: string;
	/** Answer every status call with this HTTP status. */
	statusFailure?: { status: number; code?: string };
};

export type FakeTikTokVideoCounts = {
	view_count?: number;
	like_count?: number;
	comment_count?: number;
	share_count?: number;
};

export type FakeTikTokMetricsOptions = {
	/** Public videos by id (digits) -> counts. A video that is not here is not returned, as TikTok does for a post that is not public. */
	videos?: Record<string, FakeTikTokVideoCounts>;
	/** `follower_count` of the user info answer; absent -> the answer has no `follower_count`. */
	followerCount?: number;
	/** Answer every video query with this HTTP status and API error code. */
	videoQueryFailure?: { status: number; code?: string };
	/** Raw JSON text of the `videos` list of the video query answer (replaces the built one). */
	videosRaw?: string;
};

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
	/** The Direct Post calls: init, chunk upload and status. */
	publish?: FakeTikTokPublishOptions;
	/** The metrics calls: video query and the follower count of user info. */
	metrics?: FakeTikTokMetricsOptions;
};

export type FakeTikTokCall = {
	url: string;
	search: string;
	method: string;
	authorization: string | null;
	body: URLSearchParams | null;
	/** The parsed body of a JSON call. */
	json: unknown;
	/** A chunk upload: its headers and bytes. */
	chunk: {
		contentRange: string | null;
		contentLength: string | null;
		contentType: string | null;
		bytes: Uint8Array;
	} | null;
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
	/** The bytes stored by chunk uploads, in order. */
	uploaded(): Uint8Array;
	/** How many init calls the fake saw. */
	initCount(): number;
	/** The video ids asked by each video query call, in order. */
	videoQueries(): string[][];
};

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

function videoIdsOf(body: unknown): string[] {
	if (typeof body !== "object" || body === null || !("filters" in body)) {
		return [];
	}
	const filters = body.filters;
	if (typeof filters !== "object" || filters === null) return [];
	const ids = "video_ids" in filters ? filters.video_ids : undefined;
	return Array.isArray(ids)
		? ids.filter((id): id is string => typeof id === "string")
		: [];
}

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
	const stored: Uint8Array[] = [];
	let storedBytes = 0;
	let statusCalls = 0;
	const videoQueryIds: string[][] = [];
	const starts: number[] = [];
	const chunkAnswers = new Map<number, number[]>(
		Object.entries(options.publish?.chunkStatuses ?? {}).map(([n, list]) => [
			Number(n),
			[...list],
		]),
	);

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
		const isUpload = request.method === "PUT";
		const text = request.method === "POST" ? await request.text() : "";
		const chunkBytes = isUpload
			? new Uint8Array(await request.arrayBuffer())
			: null;
		const isForm = request.headers
			.get("content-type")
			?.startsWith("application/x-www-form-urlencoded");
		const body = isForm ? new URLSearchParams(text) : null;
		let parsedJson: unknown = null;
		if (!isForm && text) {
			try {
				parsedJson = JSON.parse(text);
			} catch {
				parsedJson = null;
			}
		}
		calls.push({
			url,
			search,
			method: request.method,
			authorization,
			body,
			json: parsedJson,
			chunk: chunkBytes
				? {
						contentRange: request.headers.get("content-range"),
						contentLength: request.headers.get("content-length"),
						contentType: request.headers.get("content-type"),
						bytes: chunkBytes,
					}
				: null,
		});
		const post = options.publish ?? {};
		if (url === INIT_URL) {
			if (post.initNetworkError) throw new TypeError("network down");
			if (post.initFailure) {
				return json(
					{
						data: {},
						error: { ...OK, code: post.initFailure.code ?? "internal_error" },
					},
					post.initFailure.status,
				);
			}
			if (!accountOf(authorization)) return invalidToken();
			return json({
				data: {
					publish_id: FAKE_PUBLISH_ID,
					upload_url: post.uploadUrl ?? FAKE_UPLOAD_URL,
				},
				error: OK,
			});
		}
		if (url === "https://open-upload.tiktokapis.com/video/" && chunkBytes) {
			const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
				request.headers.get("content-range") ?? "",
			);
			if (!match) return new Response("bad range", { status: 400 });
			const first = Number(match[1]);
			const last = Number(match[2]);
			const total = Number(match[3]);
			if (!starts.includes(first)) starts.push(first);
			const number = starts.indexOf(first) + 1;
			const forced = chunkAnswers.get(number)?.shift();
			if (forced !== undefined && forced !== 0) {
				return new Response("", { status: forced });
			}
			if (first !== storedBytes || last - first + 1 !== chunkBytes.byteLength) {
				return new Response("out of order", { status: 416 });
			}
			stored.push(chunkBytes);
			storedBytes += chunkBytes.byteLength;
			return new Response("", { status: last + 1 === total ? 201 : 206 });
		}
		if (url === STATUS_URL) {
			if (post.statusFailure) {
				return json(
					{
						data: {},
						error: { ...OK, code: post.statusFailure.code ?? "internal_error" },
					},
					post.statusFailure.status,
				);
			}
			if (!accountOf(authorization)) return invalidToken();
			const list = post.statuses ?? [{ status: "PUBLISH_COMPLETE" }];
			const next = list[Math.min(statusCalls, list.length - 1)];
			statusCalls += 1;
			if (
				post.publicIdsRaw !== undefined &&
				next?.status === "PUBLISH_COMPLETE"
			) {
				return new Response(
					`{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":${post.publicIdsRaw}},"error":${JSON.stringify(OK)}}`,
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			return json({ data: next, error: OK });
		}
		if (url === VIDEO_QUERY_URL && request.method === "POST") {
			const metrics = options.metrics ?? {};
			if (metrics.videoQueryFailure) {
				return json(
					{
						data: {},
						error: {
							...OK,
							code: metrics.videoQueryFailure.code ?? "internal_error",
						},
					},
					metrics.videoQueryFailure.status,
				);
			}
			if (!accountOf(authorization)) return invalidToken();
			const asked = videoIdsOf(parsedJson);
			videoQueryIds.push(asked);
			const list =
				metrics.videosRaw ??
				`[${asked
					.filter((id) => metrics.videos?.[id])
					.map(
						(id) =>
							`{"id":${id},"view_count":${metrics.videos?.[id]?.view_count ?? 0},"like_count":${metrics.videos?.[id]?.like_count ?? 0},"comment_count":${metrics.videos?.[id]?.comment_count ?? 0},"share_count":${metrics.videos?.[id]?.share_count ?? 0}}`,
					)
					.join(",")}]`;
			return new Response(
				`{"data":{"videos":${list},"cursor":0,"has_more":false},"error":${JSON.stringify(OK)}}`,
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		}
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
					user: {
						open_id: account.openId,
						display_name: account.displayName,
						...(options.metrics?.followerCount !== undefined
							? { follower_count: options.metrics.followerCount }
							: {}),
					},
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
		uploaded() {
			const all = new Uint8Array(storedBytes);
			let at = 0;
			for (const part of stored) {
				all.set(part, at);
				at += part.byteLength;
			}
			return all;
		},
		videoQueries: () => videoQueryIds.map((ids) => [...ids]),
		initCount: () => calls.filter((call) => call.url === INIT_URL).length,
	};
}
