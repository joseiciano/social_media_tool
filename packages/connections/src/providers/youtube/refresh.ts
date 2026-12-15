import { z } from "zod";
import type {
	AdapterCtx,
	Cred,
	RefreshedCredential,
} from "../../contract/types";
import { PermanentError, ReconnectNeededError } from "../../errors";
import {
	googleFetch,
	parseGoogle,
	TOKEN_URL,
	typedErrorOfResponse,
} from "./google";
import type { YoutubeSecret } from "./secret";

const RefreshResponse = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1).optional(),
	expires_in: z.number().positive(),
	scope: z.string().optional(),
});

const ErrorReason = z.object({ error: z.string() });

function clientOf(ctx: AdapterCtx): { id: string; secret: string } {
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

/**
 * Trades the refresh token for a new access token. Google keeps the refresh token, so the stored one is
 * returned (or the one in the answer when Google sends one). `invalid_grant` means the sign-in is gone:
 * `ReconnectNeededError`. The refresh expiry is not moved: the credential keeps the one it was granted with.
 */
export async function refresh(
	ctx: AdapterCtx,
	cred: Cred<YoutubeSecret>,
): Promise<RefreshedCredential<YoutubeSecret>> {
	const client = clientOf(ctx);
	const response = await googleFetch(ctx, TOKEN_URL, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "refresh_token",
			refresh_token: cred.secret.refreshToken,
			client_id: client.id,
			client_secret: client.secret,
		}),
	});
	if (!response.ok) {
		if (response.status === 400 || response.status === 401) {
			const reason = ErrorReason.safeParse(
				await response
					.clone()
					.json()
					.catch(() => null),
			);
			if (reason.success && reason.data.error === "invalid_grant") {
				await response.body?.cancel();
				throw new ReconnectNeededError({
					message: "Google no longer accepts the saved sign-in.",
				});
			}
		}
		throw await typedErrorOfResponse(response, { connecting: false });
	}
	const token = await parseGoogle(response, RefreshResponse);
	const granted = token.scope?.split(/\s+/).filter(Boolean);
	return {
		secret: {
			...cred.secret,
			accessToken: token.access_token,
			refreshToken: token.refresh_token ?? cred.secret.refreshToken,
		},
		accessExpiresAt: new Date(ctx.now().getTime() + token.expires_in * 1000),
		refreshExpiresAt: cred.refreshExpiresAt,
		...(granted && granted.length > 0 ? { scopes: granted } : {}),
	};
}
