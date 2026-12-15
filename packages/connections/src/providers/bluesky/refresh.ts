import type { Session } from "@atproto/oauth-client";
import type {
	AdapterCtx,
	Cred,
	RefreshedCredential,
} from "../../contract/types";
import { PermanentError } from "../../errors";
import { BlueskySecret } from "./secret";
import { clientForSecret } from "./session";
import { mapSessionError } from "./vendor-errors";

function refreshedOf(
	secret: BlueskySecret,
	stored: Session,
): RefreshedCredential<BlueskySecret> {
	const { tokenSet } = stored;
	// The old refresh token is used up: when the server sends no new one, none is stored.
	const next = BlueskySecret.safeParse({
		did: tokenSet.sub,
		serverUrl: tokenSet.aud,
		dpopJwk: secret.dpopJwk,
		authMethod: stored.authMethod,
		tokenSet,
	});
	if (!next.success || next.data.did !== secret.did) {
		throw new PermanentError({
			message: "Bluesky returned a session we could not read.",
			userMessage: "Bluesky returned a session we could not read.",
		});
	}
	return {
		secret: next.data,
		accessExpiresAt: tokenSet.expires_at ? new Date(tokenSet.expires_at) : null,
		refreshExpiresAt: null,
		scopes: tokenSet.scope.split(" ").filter(Boolean),
	};
}

/**
 * Forces a refresh of the stored session. The refresh token is single use: once the library has written the
 * new session, that session is returned even when a later library step fails, so the new token is never lost.
 */
export async function refresh(
	ctx: AdapterCtx,
	cred: Cred<BlueskySecret>,
): Promise<RefreshedCredential<BlueskySecret>> {
	const { secret } = cred;
	let built: Awaited<ReturnType<typeof clientForSecret>> | undefined;
	try {
		built = await clientForSecret(ctx, secret);
		await built.client.restore(secret.did, true);
	} catch (error) {
		const written = built?.sessions.captured()?.[1];
		if (written) return refreshedOf(secret, written);
		throw mapSessionError(error, built?.recorded.lastFailure());
	}
	const written = built.sessions.captured()?.[1];
	if (!written) throw mapSessionError(new Error("No session."), undefined);
	return refreshedOf(secret, written);
}
