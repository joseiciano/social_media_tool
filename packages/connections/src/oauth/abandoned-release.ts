import { releaseCredentialLater } from "../jobs/credential-release";
import { logConnectEvent } from "./log";

/** How long after a sign-in a credential that no channel uses is released (CON-010). */
export const ABANDONED_RELEASE_DELAY_MS = 60 * 60 * 1000;

/**
 * Start the release of a credential 1 hour after a sign-in, so an abandoned account choice does
 * not keep tokens. The job does nothing when a channel uses the credential by then. A failed
 * start is logged and never fails the sign-in.
 */
export async function releaseAbandonedLater(input: {
	workspaceId: string;
	credentialId: string;
	provider: string;
	requestId: string;
	now?: () => Date;
}): Promise<void> {
	const now = input.now ?? (() => new Date());
	try {
		await releaseCredentialLater(input.workspaceId, input.credentialId, {
			runAt: new Date(now().getTime() + ABANDONED_RELEASE_DELAY_MS),
		});
	} catch {
		logConnectEvent("credential_release_not_started", {
			provider: input.provider,
			credentialId: input.credentialId,
			workspaceId: input.workspaceId,
			requestId: input.requestId,
			reason: "start_failed",
		});
	}
}
