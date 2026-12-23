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
import {
	AUTH_URL,
	callBuffer,
	callToken,
	clientOf,
	NO_LONG_LIVED_ACCESS,
	reasonOf,
	SIGN_IN_NOT_COMPLETED,
} from "./buffer-api";
import { listChannels } from "./channels";
import type { BufferSecret } from "./secret";

export const BUFFER_SCOPES = [
	"account:read",
	"posts:read",
	"posts:write",
	"offline_access",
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

/** Starts the Buffer sign-in (authorization code with PKCE S256). The verifier goes to `pending`; `hint` is not used. */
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
	url.searchParams.set("scope", BUFFER_SCOPES.join(" "));
	url.searchParams.set("state", input.state);
	url.searchParams.set("code_challenge", await challengeOf(verifier));
	url.searchParams.set("code_challenge_method", "S256");
	url.searchParams.set("prompt", "consent");
	return { url: url.toString(), state: input.state, pending: { verifier } };
}

const TokenResponse = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1).optional(),
	expires_in: z.number().positive(),
	scope: z.string().optional(),
});

export const ACCOUNT_QUERY = `query Account {
  account {
    id
    organizations {
      id
      name
      channelCount
      limits {
        channels
      }
    }
  }
}`;

export const AccountData = z.object({
	account: z.object({
		id: z.string().min(1),
		organizations: z.array(
			z.object({
				id: z.string().min(1),
				name: z.string(),
				channelCount: z.number().int().nonnegative().nullish(),
				limits: z
					.object({ channels: z.number().int().nonnegative() })
					.nullish(),
			}),
		),
	}),
});
export type BufferAccount = z.infer<typeof AccountData>["account"];

/** The account and its organizations. `connecting` is true during the sign-in. */
export async function readAccount(
	ctx: AdapterCtx,
	accessToken: string,
	connecting = false,
): Promise<BufferAccount> {
	const data = await callBuffer(
		ctx,
		{ accessToken, query: ACCOUNT_QUERY, operation: "Account", connecting },
		AccountData,
	);
	return data.account;
}

const FORM_FIELDS = (ctx: AdapterCtx) => {
	const client = clientOf(ctx);
	return { client_id: client.id, client_secret: client.secret };
};

function scopesOf(scope: string | undefined): string[] {
	const granted = scope?.split(/\s+/).filter(Boolean);
	return granted && granted.length > 0 ? granted : BUFFER_SCOPES;
}

/**
 * Finishes the sign-in: exchanges the code with the verifier, then reads the account and its organizations once.
 * One organization is stored at once; several leave `organizationId` out for the picker. Nothing is stored when a step throws.
 */
export async function completeAuthorization(
	ctx: AdapterCtx,
	input: { redirectUri: string; params: URLSearchParams; pending: unknown },
): Promise<{ credential: NewCredential<BufferSecret> }> {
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
			message: "The Buffer sign-in has no saved verifier.",
			userMessage: SIGN_IN_NOT_COMPLETED,
		});
	}
	const token = await callToken(
		ctx,
		new URLSearchParams({
			...FORM_FIELDS(ctx),
			grant_type: "authorization_code",
			code,
			redirect_uri: input.redirectUri,
			code_verifier: pending.data.verifier,
		}),
		TokenResponse,
		{ connecting: true },
	);
	if (!token.refresh_token) {
		throw new PermanentError({
			message: "Buffer returned no refresh token.",
			userMessage: NO_LONG_LIVED_ACCESS,
		});
	}
	const account = await readAccount(ctx, token.access_token, true);
	const [only, second] = account.organizations;
	if (!only) {
		throw new PermanentError({
			message: "The Buffer account has no organization.",
			userMessage:
				"Your Buffer account has no organization. Create one in Buffer, then connect again.",
		});
	}
	return {
		credential: {
			externalAccountId: account.id,
			secret: {
				accessToken: token.access_token,
				refreshToken: token.refresh_token,
				...(second ? {} : { organizationId: only.id }),
			},
			accessExpiresAt: new Date(ctx.now().getTime() + token.expires_in * 1000),
			refreshExpiresAt: null,
			scopes: scopesOf(token.scope),
		},
	};
}

/**
 * Before an organization is chosen: the account's organizations, as candidates with no platform. After: the
 * organization's channels for the platform.
 */
export async function listAccounts(
	ctx: AdapterCtx,
	cred: Cred<BufferSecret>,
	platform: PlatformId,
): Promise<AccountCandidate[]> {
	if (cred.secret.organizationId) {
		return listChannels(ctx, cred, cred.secret.organizationId, platform);
	}
	const account = await readAccount(ctx, cred.secret.accessToken);
	return account.organizations.map((organization) => ({
		platform: null,
		externalAccountId: organization.id,
		vendorChannelId: organization.id,
		handle: organization.name,
		displayName: organization.name,
	}));
}

/** The secret with `organizationId` set. An id that is not one of the account's organizations is refused. */
export async function selectOrganization(
	ctx: AdapterCtx,
	cred: Cred<BufferSecret>,
	organizationId: string,
): Promise<BufferSecret> {
	const account = await readAccount(ctx, cred.secret.accessToken);
	if (!account.organizations.some((entry) => entry.id === organizationId)) {
		throw new PermanentError({
			message: "The Buffer organization is not in this account.",
			userMessage: "That Buffer organization is not in your account.",
		});
	}
	return { ...cred.secret, organizationId };
}

/**
 * Trades the refresh token for a new access token and stores the new refresh token: Buffer refresh tokens are
 * single-use, and reusing one revokes the grant. `invalid_grant` (and a 401) means the sign-in is gone:
 * `ReconnectNeededError`. An answer with no new refresh token is also a reconnect, because the old one is spent.
 */
export async function refresh(
	ctx: AdapterCtx,
	cred: Cred<BufferSecret>,
): Promise<RefreshedCredential<BufferSecret>> {
	const token = await callToken(
		ctx,
		new URLSearchParams({
			...FORM_FIELDS(ctx),
			grant_type: "refresh_token",
			refresh_token: cred.secret.refreshToken,
		}),
		TokenResponse,
		{
			connecting: false,
			onError: async (response) =>
				response.status === 401 ||
				(response.status === 400 &&
					(await reasonOf(response)) === "invalid_grant")
					? new ReconnectNeededError({
							message: "Buffer no longer accepts the saved sign-in.",
						})
					: undefined,
		},
	);
	if (!token.refresh_token) {
		throw new ReconnectNeededError({
			message: "Buffer gave no new refresh token, and the old one is spent.",
		});
	}
	return {
		secret: {
			...cred.secret,
			accessToken: token.access_token,
			refreshToken: token.refresh_token,
		},
		accessExpiresAt: new Date(ctx.now().getTime() + token.expires_in * 1000),
		refreshExpiresAt: null,
		scopes: scopesOf(token.scope),
	};
}
