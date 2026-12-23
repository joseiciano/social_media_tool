import { z } from "zod";
import type {
	AccountCandidate,
	AdapterCtx,
	Cred,
	NewCredential,
	PlatformId,
	RefreshedCredential,
} from "../../contract/types";
import { PermanentError, ReconnectNeededError } from "../../errors";
import type { TikTokSecret } from "./secret";
import {
	AUTH_URL,
	bearerAuthorization,
	CREATOR_INFO_URL,
	callTikTok,
	callTikTokIgnoringBody,
	clientOf,
	REVOKE_URL,
	SIGN_IN_NOT_COMPLETED,
	TOKEN_URL,
	USER_INFO_URL,
} from "./tiktok-api";

export const TIKTOK_SCOPES = [
	"user.info.basic",
	"user.info.stats",
	"video.publish",
	"video.list",
];

const MAX_CODE_LENGTH = 2048;
const FORM = { "content-type": "application/x-www-form-urlencoded" };

/** Starts the TikTok sign-in (authorization code, no PKCE: Login Kit for Web lists no PKCE parameters). Scopes are comma-separated, as TikTok writes them. */
export async function beginAuthorization(
	ctx: AdapterCtx,
	input: { redirectUri: string; state: string },
): Promise<{ url: string; state: string; pending: unknown }> {
	const client = clientOf(ctx);
	const url = new URL(AUTH_URL);
	url.searchParams.set("client_key", client.key);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", TIKTOK_SCOPES.join(","));
	url.searchParams.set("redirect_uri", input.redirectUri);
	url.searchParams.set("state", input.state);
	return { url: url.toString(), state: input.state, pending: {} };
}

const TokenResponse = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1),
	expires_in: z.number().positive(),
	refresh_expires_in: z.number().positive(),
	open_id: z.string().min(1).optional(),
	scope: z.string().optional(),
});

const UserInfo = z.object({
	data: z.object({
		user: z.object({
			open_id: z.string().min(1),
			display_name: z.string().min(1),
		}),
	}),
});

const CreatorInfo = z.object({
	data: z.object({ creator_username: z.string().min(1) }),
});

function scopesOf(scope: string | undefined): string[] {
	const granted = scope?.split(/[\s,]+/).filter(Boolean);
	return granted && granted.length > 0 ? granted : TIKTOK_SCOPES;
}

const after = (ctx: AdapterCtx, seconds: number) =>
	new Date(ctx.now().getTime() + seconds * 1000);

/**
 * Finishes the sign-in: exchanges the code, reads `open_id` and the display name, then the username from `creator_info`.
 * When `creator_info` fails for any reason but a rejected token, the handle is `@<display name>` and `tiktok_username_unavailable` is logged.
 * Nothing is stored when a step throws.
 */
export async function completeAuthorization(
	ctx: AdapterCtx,
	input: { redirectUri: string; params: URLSearchParams; pending: unknown },
): Promise<{ credential: NewCredential<TikTokSecret> }> {
	const code = input.params.get("code");
	if (input.params.get("error") || !code || code.length > MAX_CODE_LENGTH) {
		throw new PermanentError({
			message: SIGN_IN_NOT_COMPLETED,
			userMessage: SIGN_IN_NOT_COMPLETED,
		});
	}
	const client = clientOf(ctx);
	const token = await callTikTok(
		ctx,
		{
			url: TOKEN_URL,
			method: "POST",
			headers: FORM,
			body: new URLSearchParams({
				client_key: client.key,
				client_secret: client.secret,
				code,
				grant_type: "authorization_code",
				redirect_uri: input.redirectUri,
			}),
			connecting: true,
		},
		TokenResponse,
	);
	const authorization = bearerAuthorization(token.access_token);
	const info = await callTikTok(
		ctx,
		{
			url: `${USER_INFO_URL}?fields=open_id,display_name`,
			headers: { authorization },
			connecting: true,
		},
		UserInfo,
	);
	const { open_id: openId, display_name: displayName } = info.data.user;

	let authFailed = false;
	let username = displayName;
	try {
		const creator = await callTikTok(
			ctx,
			{
				url: CREATOR_INFO_URL,
				method: "POST",
				headers: {
					authorization,
					"content-type": "application/json; charset=UTF-8",
				},
				body: "{}",
				connecting: true,
			},
			CreatorInfo,
			(response, reason) => {
				authFailed =
					response.status === 401 || reason === "access_token_invalid";
				return undefined;
			},
		);
		username = creator.data.creator_username;
	} catch (error) {
		if (authFailed) throw error;
		ctx.log("tiktok_username_unavailable", {});
	}

	return {
		credential: {
			externalAccountId: openId,
			secret: {
				accessToken: token.access_token,
				refreshToken: token.refresh_token,
				openId,
				username,
				displayName,
			},
			accessExpiresAt: after(ctx, token.expires_in),
			refreshExpiresAt: after(ctx, token.refresh_expires_in),
			scopes: scopesOf(token.scope),
		},
	};
}

/** The one account of this sign-in, from the saved secret: no call. */
export async function listAccounts(
	_ctx: AdapterCtx,
	cred: Cred<TikTokSecret>,
	_platform: PlatformId,
): Promise<AccountCandidate[]> {
	return [
		{
			platform: "tiktok",
			externalAccountId: cred.externalAccountId,
			vendorChannelId: cred.externalAccountId,
			handle: `@${cred.secret.username}`,
			displayName: cred.secret.displayName,
		},
	];
}

/**
 * Trades the refresh token for a new access token and stores the new refresh token (TikTok rotates it and stops the old one).
 * `invalid_grant` or `401` means the sign-in is gone: `ReconnectNeededError`.
 * The 180 days run from the first sign-in, so `refreshExpiresAt` is the earlier of the stored end and now plus `refresh_expires_in`.
 */
export async function refresh(
	ctx: AdapterCtx,
	cred: Cred<TikTokSecret>,
): Promise<RefreshedCredential<TikTokSecret>> {
	const client = clientOf(ctx);
	const token = await callTikTok(
		ctx,
		{
			url: TOKEN_URL,
			method: "POST",
			headers: FORM,
			body: new URLSearchParams({
				client_key: client.key,
				client_secret: client.secret,
				grant_type: "refresh_token",
				refresh_token: cred.secret.refreshToken,
			}),
		},
		TokenResponse,
		(response, reason) =>
			response.status === 401 || reason === "invalid_grant"
				? new ReconnectNeededError({
						message: "TikTok no longer accepts the saved sign-in.",
					})
				: undefined,
	);
	const issuedEnd = after(ctx, token.refresh_expires_in);
	const stored = cred.refreshExpiresAt;
	return {
		secret: {
			...cred.secret,
			accessToken: token.access_token,
			refreshToken: token.refresh_token,
		},
		accessExpiresAt: after(ctx, token.expires_in),
		refreshExpiresAt:
			stored && stored.getTime() < issuedEnd.getTime() ? stored : issuedEnd,
		scopes: scopesOf(token.scope),
	};
}

/**
 * Removes the tool's access at TikTok by revoking the access token. A 400 `invalid_token` or `invalid_grant` (a token
 * TikTok no longer knows) counts as done. A network failure is `UnknownOutcomeError`.
 */
export async function revoke(
	ctx: AdapterCtx,
	cred: Cred<TikTokSecret>,
): Promise<void> {
	const client = clientOf(ctx);
	await callTikTokIgnoringBody(
		ctx,
		{
			url: REVOKE_URL,
			method: "POST",
			headers: FORM,
			body: new URLSearchParams({
				client_key: client.key,
				client_secret: client.secret,
				token: cred.secret.accessToken,
			}),
			creates: true,
		},
		(response, reason) =>
			response.status === 400 &&
			(reason === "invalid_token" || reason === "invalid_grant"),
	);
}
