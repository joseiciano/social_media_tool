import { z } from "zod";
import { READONLY_SCOPE, UPLOAD_SCOPE } from "./authorize";
import {
	ANALYTICS_URL,
	AUTH_URL,
	CHANNELS_URL,
	REVOKE_URL,
	TOKEN_URL,
	VIDEOS_URL,
} from "./google";

export type FakeChannel = { id: string; title: string; customUrl?: string };

export const FAKE_CHANNEL_1: FakeChannel = {
	id: "UC-fake-channel-0001",
	title: "First Channel",
	customUrl: "@firstchannel",
};
export const FAKE_CHANNEL_2: FakeChannel = {
	id: "UC-fake-channel-0002",
	title: "Second Channel",
};

export type FakeGoogleOptions = {
	/** Authorization code -> the channel the user picked in the chooser. */
	codes?: Record<string, FakeChannel>;
	/** Scopes the token response names. Default: both YouTube scopes. */
	scope?: string;
	/** Leave `refresh_token` out of the token response. */
	noRefreshToken?: boolean;
	/** The channel of any access token the fake did not issue (a stored credential of a test). */
	otherTokens?: FakeChannel;
	/** Refresh tokens the fake already knows (a stored credential of a test) -> their channel. */
	refreshTokens?: Record<string, FakeChannel>;
	/** Answer the revoke call with this status and error. */
	revokeFailure?: { status: number; error?: string };
	/** The refresh answer carries a new refresh token (Google does not do this today). */
	rotateRefreshToken?: boolean;
	/** Answer the token call with this status and error. */
	tokenFailure?: { status: number; error?: string };
	/** The `status.longUploadsStatus` the channels call returns; absent leaves the field out. */
	longUploadsStatus?: string;
	/** Answer the channels call with this status and reason. */
	channelsFailure?: { status: number; reason?: string };
	/** The channel list is empty (a Google account without a channel). */
	noChannels?: boolean;
	/** Answer the channels call with a redirect. */
	channelsRedirect?: boolean;
	/** `statistics` of the channel in the channels answer (counts are strings, as Google sends them). */
	channelStatistics?: {
		subscriberCount?: string;
		hiddenSubscriberCount?: boolean;
	};
	/** Videos the `videos.list` call knows: id -> `statistics` (a missing id is not returned). */
	videoStatistics?: Record<string, Record<string, string>>;
	/** Answer the `videos.list` call with this status and reason. */
	videosFailure?: { status: number; reason?: string };
	/** `snippet.publishedAt` per video id (default `FAKE_PUBLISHED_AT`). */
	videoPublishedAt?: Record<string, string>;
	/** Analytics report rows per video id: header name -> value. A video without an entry has no rows. */
	analyticsVideos?: Record<string, Record<string, number>>;
	/** Audience rows `[ageGroup, gender, viewerPercentage]`; none gives an answer without `rows`. */
	analyticsAudience?: [string, string, number][];
	/** Answer every Analytics call with this status and reason. */
	analyticsFailure?: { status: number; reason?: string };
};

export const FAKE_PUBLISHED_AT = "2026-11-01T10:00:00Z";

export type FakeGoogleCall = {
	url: string;
	method: string;
	authorization: string | null;
	body: URLSearchParams | null;
};

export const FAKE_CLIENT_ID =
	"fake-youtube-client-id.apps.googleusercontent.com";
export const FAKE_CLIENT_SECRET = "fake-youtube-client-secret";
export const BOTH_SCOPES = `${UPLOAD_SCOPE} ${READONLY_SCOPE}`;

export type FakeGoogle = {
	fetch: typeof fetch;
	calls: FakeGoogleCall[];
	/** Refresh tokens Google still honors. */
	liveRefreshTokens(): string[];
	/** The code Google would put on the callback after the user picked `channel`. */
	approve(channel: FakeChannel): URLSearchParams;
	/** The `state` of an authorization URL. */
	stateOf(url: string): string;
};

/** A fake Google: the token endpoint and `channels.list?mine=true`. No live call. */
export function createFakeGoogle(options: FakeGoogleOptions = {}): FakeGoogle {
	const codes = new Map<string, FakeChannel>(
		Object.entries(options.codes ?? {}),
	);
	const tokens = new Map<string, FakeChannel>();
	const refreshTokens = new Map<string, FakeChannel>(
		Object.entries(options.refreshTokens ?? {}),
	);
	const calls: FakeGoogleCall[] = [];
	let counter = 0;

	const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const url = new URL(request.url);
		const body =
			request.method === "POST"
				? new URLSearchParams(await request.clone().text())
				: null;
		calls.push({
			url: request.url,
			method: request.method,
			authorization: request.headers.get("authorization"),
			body,
		});
		if (url.origin + url.pathname === TOKEN_URL) {
			if (options.tokenFailure) {
				return Response.json(
					{ error: options.tokenFailure.error ?? "invalid_request" },
					{ status: options.tokenFailure.status },
				);
			}
			if (body?.get("grant_type") === "refresh_token") {
				const channel = refreshTokens.get(body.get("refresh_token") ?? "");
				if (
					body.get("client_id") !== FAKE_CLIENT_ID ||
					body.get("client_secret") !== FAKE_CLIENT_SECRET ||
					!channel
				) {
					return Response.json({ error: "invalid_grant" }, { status: 400 });
				}
				counter += 1;
				const accessToken = `fake-access-token-${counter}`;
				tokens.set(accessToken, channel);
				const rotated = `fake-refresh-token-${counter}`;
				if (options.rotateRefreshToken) refreshTokens.set(rotated, channel);
				return Response.json({
					access_token: accessToken,
					expires_in: 3599,
					token_type: "Bearer",
					scope: options.scope ?? BOTH_SCOPES,
					...(options.rotateRefreshToken ? { refresh_token: rotated } : {}),
				});
			}
			const code = body?.get("code") ?? "";
			const channel = codes.get(code);
			if (
				body?.get("grant_type") !== "authorization_code" ||
				body.get("client_id") !== FAKE_CLIENT_ID ||
				body.get("client_secret") !== FAKE_CLIENT_SECRET ||
				!channel
			) {
				return Response.json({ error: "invalid_grant" }, { status: 400 });
			}
			codes.delete(code);
			counter += 1;
			const accessToken = `fake-access-token-${counter}`;
			tokens.set(accessToken, channel);
			if (!options.noRefreshToken) {
				refreshTokens.set(`fake-refresh-token-${counter}`, channel);
			}
			return Response.json({
				access_token: accessToken,
				expires_in: 3599,
				token_type: "Bearer",
				scope: options.scope ?? BOTH_SCOPES,
				...(options.noRefreshToken
					? {}
					: { refresh_token: `fake-refresh-token-${counter}` }),
			});
		}
		if (url.origin + url.pathname === REVOKE_URL) {
			if (options.revokeFailure) {
				return Response.json(
					{ error: options.revokeFailure.error ?? "invalid_request" },
					{ status: options.revokeFailure.status },
				);
			}
			const token = body?.get("token") ?? "";
			if (!refreshTokens.delete(token)) {
				return Response.json({ error: "invalid_token" }, { status: 400 });
			}
			return new Response(null, { status: 200 });
		}
		if (url.origin + url.pathname === VIDEOS_URL) {
			if (options.videosFailure) {
				return Response.json(
					{
						error: {
							errors: [
								{ reason: options.videosFailure.reason ?? "backendError" },
							],
						},
					},
					{ status: options.videosFailure.status },
				);
			}
			const known = options.videoStatistics ?? {};
			const ids = (url.searchParams.get("id") ?? "").split(",");
			return Response.json({
				items: ids
					.filter((id) => id in known)
					.map((id) => ({
						id,
						statistics: known[id],
						snippet: {
							publishedAt: options.videoPublishedAt?.[id] ?? FAKE_PUBLISHED_AT,
						},
					})),
			});
		}
		if (url.origin + url.pathname === ANALYTICS_URL) {
			if (options.analyticsFailure) {
				return Response.json(
					{
						error: {
							errors: [
								{ reason: options.analyticsFailure.reason ?? "backendError" },
							],
						},
					},
					{ status: options.analyticsFailure.status },
				);
			}
			const metrics = (url.searchParams.get("metrics") ?? "").split(",");
			if (url.searchParams.get("dimensions") === "ageGroup,gender") {
				const rows = options.analyticsAudience ?? [];
				return Response.json({
					columnHeaders: [
						{ name: "ageGroup" },
						{ name: "gender" },
						{ name: "viewerPercentage" },
					],
					...(rows.length > 0 ? { rows } : {}),
				});
			}
			const id = (url.searchParams.get("filters") ?? "").replace("video==", "");
			const values = options.analyticsVideos?.[id];
			return Response.json({
				columnHeaders: [...metrics].reverse().map((name) => ({ name })),
				...(values
					? {
							rows: [
								[...metrics].reverse().map((name) => values[name] ?? null),
							],
						}
					: {}),
			});
		}
		if (url.origin + url.pathname === CHANNELS_URL) {
			if (options.channelsRedirect) {
				return new Response(null, {
					status: 302,
					headers: { location: "https://evil.example/" },
				});
			}
			if (options.channelsFailure) {
				return Response.json(
					{
						error: {
							errors: [
								{ reason: options.channelsFailure.reason ?? "backendError" },
							],
						},
					},
					{ status: options.channelsFailure.status },
				);
			}
			const channel =
				tokens.get(
					(request.headers.get("authorization") ?? "").replace(/^Bearer /, ""),
				) ?? options.otherTokens;
			if (!channel) return Response.json({ error: {} }, { status: 401 });
			if (options.noChannels) return Response.json({ items: [] });
			return Response.json({
				items: [
					{
						id: channel.id,
						snippet: {
							title: channel.title,
							...(channel.customUrl ? { customUrl: channel.customUrl } : {}),
						},
						...(options.channelStatistics
							? { statistics: options.channelStatistics }
							: {}),
						status: {
							privacyStatus: "public",
							...(options.longUploadsStatus
								? { longUploadsStatus: options.longUploadsStatus }
								: {}),
						},
					},
				],
			});
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;

	return {
		fetch: fakeFetch,
		calls,
		liveRefreshTokens: () => [...refreshTokens.keys()],
		approve(channel) {
			counter += 1;
			const code = `fake-code-${counter}`;
			codes.set(code, channel);
			return new URLSearchParams({ code });
		},
		stateOf(url) {
			if (!url.startsWith(AUTH_URL)) throw new Error("Not a Google URL.");
			return z.string().parse(new URL(url).searchParams.get("state"));
		},
	};
}
