import type { AdapterCtx, Cred } from "../../contract/types";
import { RetryableError, UnknownOutcomeError } from "../../errors";
import type { BlueskySecret } from "./secret";
import { clientForSecret } from "./session";
import { mapSessionError, typedErrorOfFailure } from "./vendor-errors";

function unreachable(): UnknownOutcomeError {
	return new UnknownOutcomeError({
		message: "Bluesky could not be reached to end the session.",
	});
}

/**
 * Ends the session on the user's authorization server: the library reads `revocation_endpoint` from the
 * server metadata and posts the token, and hides a failure of that post. So the last call is checked here:
 * a network failure, 429 or 5xx is an error to retry; a server with no endpoint or one that answers 4xx is done.
 */
export async function revoke(
	ctx: AdapterCtx,
	cred: Cred<BlueskySecret>,
): Promise<void> {
	let recorded:
		| Awaited<ReturnType<typeof clientForSecret>>["recorded"]
		| undefined;
	try {
		const built = await clientForSecret(ctx, cred.secret);
		recorded = built.recorded;
		await built.client.revoke(cred.secret.did);
	} catch (error) {
		const mapped = mapSessionError(error, recorded?.lastFailure());
		if (
			mapped instanceof RetryableError &&
			recorded?.lastFailure()?.kind === "network"
		) {
			throw unreachable();
		}
		throw mapped;
	}
	const last = recorded?.lastFailure();
	if (last?.kind === "network") throw unreachable();
	if (last?.kind === "status" && (last.status === 429 || last.status >= 500)) {
		throw typedErrorOfFailure(last);
	}
}
