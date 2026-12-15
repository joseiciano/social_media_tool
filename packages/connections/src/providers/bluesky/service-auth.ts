import type { OAuthSession } from "@atproto/oauth-client";
import { RetryableError } from "../../errors";
import type { BlueskySecret } from "./secret";
import { typedErrorOfResponse } from "./vendor-errors";

/** A service token is asked for just before it is used and lives this long. */
const SERVICE_TOKEN_SECONDS = 30 * 60;
/** An access token with less life left than this is not used: the library would refresh it and lose the new single-use refresh token. */
export const MIN_TOKEN_LIFE_MS = 30_000;

export const REFUSED = "Bluesky refused the request.";

/** Throws when the stored access token is about to end. Refreshing is the job of the credential layer, not of publish. */
export function assertFreshToken(secret: BlueskySecret, nowMs: number): void {
	const expiresAt = secret.tokenSet.expires_at
		? new Date(secret.tokenSet.expires_at).getTime()
		: null;
	if (expiresAt !== null && expiresAt - nowMs < MIN_TOKEN_LIFE_MS) {
		throw new RetryableError({
			message: "The Bluesky sign-in needs a refresh first.",
		});
	}
}

/** The DID of a server: `did:web:<host>`. The host comes from the stored session, never from the handle. */
export function didWebOf(url: string): string {
	return `did:web:${new URL(url).host}`;
}

/**
 * `com.atproto.server.getServiceAuth` on the user's server: a short token for one call (`lxm`) to one
 * service (`aud`). It is used in the step that asks for it and is never returned from a step.
 */
export async function getServiceToken(
	session: OAuthSession,
	input: { aud: string; lxm: string; nowMs: number },
): Promise<string> {
	const query = new URLSearchParams({
		aud: input.aud,
		lxm: input.lxm,
		exp: String(Math.floor(input.nowMs / 1000) + SERVICE_TOKEN_SECONDS),
	});
	const response = await session.fetchHandler(
		`/xrpc/com.atproto.server.getServiceAuth?${query}`,
	);
	if (!response.ok) {
		await response.body?.cancel();
		throw typedErrorOfResponse(response, input.nowMs, REFUSED);
	}
	const body = (await response.json()) as { token?: unknown };
	if (typeof body.token !== "string" || body.token === "") {
		throw new RetryableError({
			message: "Bluesky returned no service token.",
		});
	}
	return body.token;
}
