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
import type { XSecret } from "./secret";
import { checkSpend } from "./spend";
import {
	AUTH_URL,
	basicAuthorization,
	bearerAuthorization,
	callX,
	callXIgnoringBody,
	clientOf,
	NO_LONG_LIVED_ACCESS,
	REVOKE_URL,
	reasonOf,
	SIGN_IN_NOT_COMPLETED,
	TOKEN_URL,
	USERS_ME_URL,
} from "./x-api";

export const X_SCOPES = [
	"tweet.read",
	"tweet.write",
	"users.read",
	"media.write",
	"offline.access",
];

const MAX_CODE_LENGTH = 2048;
const VERIFIER_LENGTH = 64;
const ALPHABET =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";

const Pending = z.object({ verifier: z.string().min(43).max(128) });

function base64Url(bytes: Uint8Array): string {
	let text = "";
	for (const byte of bytes) text += String.fromCharCode(byte);
	return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 64 random characters of the PKCE alphabet. Bytes that would bias the pick are skipped. */
function newVerifier(): string {
	const limit = 256 - (256 % ALPHABET.length);
	let verifier = "";
	while (verifier.length < VERIFIER_LENGTH) {
		for (const byte of crypto.getRandomValues(new Uint8Array(64))) {
			if (byte < limit && verifier.length < VERIFIER_LENGTH) {
				verifier += ALPHABET[byte % ALPHABET.length];
			}
		}
	}
	return verifier;
}

/** The S256 challenge of a verifier: base64url of its SHA-256. */
export async function challengeOf(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(verifier),
	);
	return base64Url(new Uint8Array(digest));
}

/** Starts the X sign-in (authorization code with PKCE S256). The verifier goes to `pending`; `hint` is not used. */
export async function beginAuthorization(
	ctx: AdapterCtx,
	input: { redirectUri: string; state: string },
): Promise<{ url: string; state: string; pending: unknown }> {
	const client = clientOf(ctx);
	const verifier = newVerifier();
	const url = new URL(AUTH_URL);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("client_id", client.id);
	url.searchParams.set("redirect_uri", input.redirectUri);
	url.searchParams.set("scope", X_SCOPES.join(" "));
	url.searchParams.set("state", input.state);
	url.searchParams.set("code_challenge", await challengeOf(verifier));
	url.searchParams.set("code_challenge_method", "S256");
	return { url: url.toString(), state: input.state, pending: { verifier } };
}

const TokenResponse = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1).optional(),
	expires_in: z.number().positive(),
	scope: z.string().optional(),
});

const UsersMe = z.object({
	data: z.object({
		id: z.string().min(1),
		name: z.string().min(1),
		username: z.string().min(1),
	}),
});

const FORM = { "content-type": "application/x-www-form-urlencoded" };

function scopesOf(scope: string | undefined): string[] {
	const granted = scope?.split(/\s+/).filter(Boolean);
	return granted && granted.length > 0 ? granted : X_SCOPES;
}

/** Finishes the sign-in: exchanges the code with the verifier, then reads the account once. Nothing is stored when a step throws. */
export async function completeAuthorization(
	ctx: AdapterCtx,
	input: { redirectUri: string; params: URLSearchParams; pending: unknown },
): Promise<{ credential: NewCredential<XSecret> }> {
	const code = input.params.get("code");
	if (input.params.get("error") || !code || code.length > MAX_CODE_LENGTH) {
		throw new PermanentError({
			message: SIGN_IN_NOT_COMPLETED,
			userMessage: SIGN_IN_NOT_COMPLETED,
		});
	}
	const pending = Pending.safeParse(input.pending);
	if (!pending.success) {
		throw new PermanentError({
			message: "The X sign-in has no saved verifier.",
			userMessage: SIGN_IN_NOT_COMPLETED,
		});
	}
	const client = clientOf(ctx);
	await checkSpend(ctx, { item: "user_read" }, { connecting: true });
	const token = await callX(
		ctx,
		{
			url: TOKEN_URL,
			method: "POST",
			headers: { ...FORM, authorization: basicAuthorization(client) },
			body: new URLSearchParams({
				grant_type: "authorization_code",
				code,
				redirect_uri: input.redirectUri,
				code_verifier: pending.data.verifier,
				client_id: client.id,
			}),
			connecting: true,
		},
		TokenResponse,
	);
	if (!token.refresh_token) {
		throw new PermanentError({
			message: "X returned no refresh token.",
			userMessage: NO_LONG_LIVED_ACCESS,
		});
	}
	const me = await callX(
		ctx,
		{
			url: USERS_ME_URL,
			headers: { authorization: bearerAuthorization(token.access_token) },
			connecting: true,
			cost: { item: "user_read" },
		},
		UsersMe,
	);
	return {
		credential: {
			externalAccountId: me.data.id,
			secret: {
				accessToken: token.access_token,
				refreshToken: token.refresh_token,
				username: me.data.username,
				name: me.data.name,
			},
			accessExpiresAt: new Date(ctx.now().getTime() + token.expires_in * 1000),
			refreshExpiresAt: null,
			scopes: scopesOf(token.scope),
		},
	};
}

/** The one account of this sign-in, from the saved secret: X charges for every read, so there is no second call. */
export async function listAccounts(
	_ctx: AdapterCtx,
	cred: Cred<XSecret>,
	_platform: PlatformId,
): Promise<AccountCandidate[]> {
	return [
		{
			platform: "x",
			externalAccountId: cred.externalAccountId,
			vendorChannelId: cred.externalAccountId,
			handle: `@${cred.secret.username}`,
			displayName: cred.secret.name,
		},
	];
}

/**
 * Trades the refresh token for a new access token and stores the new refresh token (X treats it as single-use).
 * `invalid_grant` means the sign-in is gone: `ReconnectNeededError`. `refreshExpiresAt` stays null.
 */
export async function refresh(
	ctx: AdapterCtx,
	cred: Cred<XSecret>,
): Promise<RefreshedCredential<XSecret>> {
	const client = clientOf(ctx);
	const token = await callX(
		ctx,
		{
			url: TOKEN_URL,
			method: "POST",
			headers: { ...FORM, authorization: basicAuthorization(client) },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				refresh_token: cred.secret.refreshToken,
				client_id: client.id,
			}),
		},
		TokenResponse,
		async (response) =>
			response.status === 400 && (await reasonOf(response)) === "invalid_grant"
				? new ReconnectNeededError({
						message: "X no longer accepts the saved sign-in.",
					})
				: undefined,
	);
	return {
		secret: {
			...cred.secret,
			accessToken: token.access_token,
			refreshToken: token.refresh_token ?? cred.secret.refreshToken,
		},
		accessExpiresAt: new Date(ctx.now().getTime() + token.expires_in * 1000),
		refreshExpiresAt: null,
		scopes: scopesOf(token.scope),
	};
}

/**
 * Removes the tool's access at X by revoking the refresh token. A token X no longer knows counts as done.
 * A network failure is `UnknownOutcomeError`.
 */
export async function revoke(
	ctx: AdapterCtx,
	cred: Cred<XSecret>,
): Promise<void> {
	const client = clientOf(ctx);
	await callXIgnoringBody(
		ctx,
		{
			url: REVOKE_URL,
			method: "POST",
			headers: { ...FORM, authorization: basicAuthorization(client) },
			body: new URLSearchParams({
				token: cred.secret.refreshToken,
				token_type_hint: "refresh_token",
				client_id: client.id,
			}),
			creates: true,
		},
		async (response) => {
			if (response.status !== 400) return false;
			const reason = await reasonOf(response);
			return reason === "invalid_token" || reason === "invalid_grant";
		},
	);
}
