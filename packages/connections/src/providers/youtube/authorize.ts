import { z } from "zod";
import type {
	AccountCandidate,
	AdapterCtx,
	Cred,
	NewCredential,
	PlatformId,
} from "../../contract/types";
import { PermanentError } from "../../errors";
import { candidateOf, fetchMyChannel } from "./channels";
import {
	AUTH_URL,
	googleFetch,
	parseGoogle,
	SIGN_IN_FAILED,
	TOKEN_URL,
	typedErrorOfResponse,
} from "./google";
import type { YoutubeSecret } from "./secret";

export const UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
export const READONLY_SCOPE =
	"https://www.googleapis.com/auth/youtube.readonly";
export const REQUIRED_SCOPES = [UPLOAD_SCOPE, READONLY_SCOPE];

const TESTING_REFRESH_MS = 7 * 24 * 3_600_000;
const MAX_CODE_LENGTH = 2048;

const MISSING_SCOPE =
	"Allow both YouTube permissions (upload and view) to connect this channel.";

function credentials(ctx: AdapterCtx): { id: string; secret: string } {
	const id = ctx.env.YOUTUBE_CLIENT_ID;
	const secret = ctx.env.YOUTUBE_CLIENT_SECRET;
	if (!id || !secret) {
		throw new PermanentError({
			message: "YouTube is not set up on this server.",
			userMessage: "YouTube is not set up on this server.",
		});
	}
	return { id, secret };
}

/** Starts the Google sign-in. No PKCE: Google's web server flow uses the client secret. `pending` is empty and `hint` is not used. */
export async function beginAuthorization(
	ctx: AdapterCtx,
	input: { redirectUri: string; state: string },
): Promise<{ url: string; state: string; pending: unknown }> {
	const client = credentials(ctx);
	const url = new URL(AUTH_URL);
	url.searchParams.set("client_id", client.id);
	url.searchParams.set("redirect_uri", input.redirectUri);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", REQUIRED_SCOPES.join(" "));
	url.searchParams.set("access_type", "offline");
	url.searchParams.set("prompt", "select_account consent");
	url.searchParams.set("include_granted_scopes", "true");
	url.searchParams.set("state", input.state);
	return { url: url.toString(), state: input.state, pending: {} };
}

const TokenResponse = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1).optional(),
	expires_in: z.number().positive(),
	scope: z.string().default(""),
});

/** Finishes the sign-in: exchanges the code, checks both scopes, reads the chosen channel. Nothing is stored when a step throws. */
export async function completeAuthorization(
	ctx: AdapterCtx,
	input: { redirectUri: string; params: URLSearchParams },
): Promise<{ credential: NewCredential<YoutubeSecret> }> {
	if (input.params.get("error")) {
		throw new PermanentError({
			message: "The Google sign-in was not allowed.",
			userMessage:
				input.params.get("error") === "access_denied"
					? "The sign-in on Google was not allowed."
					: SIGN_IN_FAILED,
		});
	}
	const code = input.params.get("code");
	if (!code || code.length > MAX_CODE_LENGTH) {
		throw new PermanentError({
			message: "The Google sign-in returned no code.",
			userMessage: SIGN_IN_FAILED,
		});
	}
	const client = credentials(ctx);
	const response = await googleFetch(ctx, TOKEN_URL, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code,
			redirect_uri: input.redirectUri,
			client_id: client.id,
			client_secret: client.secret,
		}),
	});
	if (!response.ok) {
		throw await typedErrorOfResponse(response, { connecting: true });
	}
	const token = await parseGoogle(response, TokenResponse);
	const granted = new Set(token.scope.split(/\s+/).filter(Boolean));
	if (!REQUIRED_SCOPES.every((scope) => granted.has(scope))) {
		throw new PermanentError({
			message: "The Google sign-in did not grant both YouTube scopes.",
			userMessage: MISSING_SCOPE,
		});
	}
	if (!token.refresh_token) {
		throw new PermanentError({
			message: "Google returned no refresh token.",
			userMessage: SIGN_IN_FAILED,
		});
	}
	const channel = await fetchMyChannel(ctx, token.access_token, {
		connecting: true,
	});
	const now = ctx.now().getTime();
	const testing =
		(ctx.env as { YOUTUBE_OAUTH_TESTING?: string }).YOUTUBE_OAUTH_TESTING ===
		"1";
	return {
		credential: {
			externalAccountId: channel.channelId,
			secret: {
				accessToken: token.access_token,
				refreshToken: token.refresh_token,
				channelId: channel.channelId,
			},
			accessExpiresAt: new Date(now + token.expires_in * 1000),
			refreshExpiresAt: testing ? new Date(now + TESTING_REFRESH_MS) : null,
			scopes: [...granted],
		},
	};
}

/** The one channel of this sign-in, read again. */
export async function listAccounts(
	ctx: AdapterCtx,
	cred: Cred<YoutubeSecret>,
	_platform: PlatformId,
): Promise<AccountCandidate[]> {
	const channel = await fetchMyChannel(ctx, cred.secret.accessToken, {
		connecting: false,
	});
	return [candidateOf(channel)];
}
