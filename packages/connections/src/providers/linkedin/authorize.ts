import { z } from "zod";
import type {
	AccountCandidate,
	AdapterCtx,
	Cred,
	NewCredential,
	PlatformId,
} from "../../contract/types";
import { PermanentError } from "../../errors";
import {
	AUTH_URL,
	linkedinFetch,
	parseLinkedin,
	SIGN_IN_FAILED,
	TOKEN_URL,
	typedErrorOfResponse,
} from "./http";
import type { LinkedinSecret } from "./secret";
import { candidateOf, fetchUserinfo } from "./userinfo";

export const REQUIRED_SCOPES = ["openid", "profile", "w_member_social"];

const MAX_CODE_LENGTH = 2048;

function credentials(ctx: AdapterCtx): { id: string; secret: string } {
	const id = ctx.env.LINKEDIN_CLIENT_ID;
	const secret = ctx.env.LINKEDIN_CLIENT_SECRET;
	if (!id || !secret) {
		throw new PermanentError({
			message: "LinkedIn is not set up on this server.",
			userMessage: "LinkedIn is not set up on this server.",
		});
	}
	return { id, secret };
}

const Pending = z.object({ state: z.string().min(1) });

/** Starts the LinkedIn sign-in. No PKCE: the web flow uses the client secret. `pending` keeps the state to compare at the callback; `hint` is not used. */
export async function beginAuthorization(
	ctx: AdapterCtx,
	input: { redirectUri: string; state: string; hint?: string },
): Promise<{ url: string; state: string; pending: unknown }> {
	const client = credentials(ctx);
	const url = new URL(AUTH_URL);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("client_id", client.id);
	url.searchParams.set("redirect_uri", input.redirectUri);
	url.searchParams.set("state", input.state);
	url.searchParams.set("scope", REQUIRED_SCOPES.join(" "));
	return {
		url: url.toString(),
		state: input.state,
		pending: { state: input.state },
	};
}

const TokenResponse = z.object({
	access_token: z.string().min(1).max(1000),
	expires_in: z.number().positive(),
	scope: z.string().optional(),
});

/** Finishes the sign-in: checks the state, exchanges the code, reads the member. Nothing is stored when a step throws. */
export async function completeAuthorization(
	ctx: AdapterCtx,
	input: { redirectUri: string; params: URLSearchParams; pending: unknown },
): Promise<{ credential: NewCredential<LinkedinSecret> }> {
	const error = input.params.get("error");
	if (error) {
		throw new PermanentError({
			message: "The LinkedIn sign-in was not allowed.",
			userMessage: error.startsWith("user_cancelled")
				? "The sign-in on LinkedIn was not allowed."
				: SIGN_IN_FAILED,
		});
	}
	const pending = Pending.safeParse(input.pending);
	const state = input.params.get("state");
	if (!pending.success || !state || state !== pending.data.state) {
		throw new PermanentError({
			message: "The LinkedIn sign-in came back with the wrong state.",
			userMessage: SIGN_IN_FAILED,
		});
	}
	const code = input.params.get("code");
	if (!code || code.length > MAX_CODE_LENGTH) {
		throw new PermanentError({
			message: "The LinkedIn sign-in returned no code.",
			userMessage: SIGN_IN_FAILED,
		});
	}
	const client = credentials(ctx);
	const response = await linkedinFetch(ctx, TOKEN_URL, {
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
		throw typedErrorOfResponse(response, {
			connecting: true,
			now: ctx.now(),
		});
	}
	const token = await parseLinkedin(response, TokenResponse);
	const granted = token.scope
		? token.scope.split(/[\s,]+/).filter(Boolean)
		: REQUIRED_SCOPES;
	if (!granted.includes("w_member_social")) {
		throw new PermanentError({
			message: "The LinkedIn sign-in did not grant the posting scope.",
			userMessage: "Allow LinkedIn to post for you to connect this profile.",
		});
	}
	const member = await fetchUserinfo(ctx, token.access_token, {
		connecting: true,
	});
	return {
		credential: {
			externalAccountId: member.sub,
			secret: { accessToken: token.access_token },
			accessExpiresAt: new Date(ctx.now().getTime() + token.expires_in * 1000),
			refreshExpiresAt: null,
			scopes: granted,
		},
	};
}

/** The one profile of this sign-in, read again. */
export async function listAccounts(
	ctx: AdapterCtx,
	cred: Cred<LinkedinSecret>,
	_platform: PlatformId,
): Promise<AccountCandidate[]> {
	const member = await fetchUserinfo(ctx, cred.secret.accessToken, {
		connecting: false,
	});
	return [candidateOf(member)];
}
