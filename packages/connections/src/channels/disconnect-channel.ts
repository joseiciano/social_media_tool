import { withTransaction } from "@app/db";
import { z } from "zod";
import { releaseCredentialLater } from "../jobs/credential-release";
import { logConnectEvent } from "../oauth/log";
import { ChannelNotFoundError } from "../stores/errors";

export const DisconnectChannelInput = z.object({ channelId: z.uuid() });

/**
 * Remove one channel of the workspace and start the release of its credential. Rows of other
 * modules go with the channel through their own foreign keys; their jobs stop at `isCurrent`.
 * The credential job runs after the commit, so it sees the channel gone; it keeps the credential
 * while another channel uses it. A channel of another workspace is `ChannelNotFoundError`.
 * Needs a DB scope.
 */
export async function disconnectChannel(input: {
	workspaceId: string;
	channelId: string;
	requestId?: string;
}): Promise<{ credentialId: string }> {
	const { workspaceId, requestId } = input;
	const parsed = DisconnectChannelInput.safeParse({
		channelId: input.channelId,
	});
	if (!parsed.success) throw new ChannelNotFoundError();
	const { channelId } = parsed.data;

	const removed = await withTransaction(async (tx) => {
		const result = await tx.query<{ credential_id: string; provider: string }>(
			`WITH removed AS (
				DELETE FROM channel WHERE id = $1 AND workspace_id = $2
				RETURNING credential_id
			)
			SELECT removed.credential_id, pc.provider
			FROM removed
			JOIN provider_credential pc ON pc.id = removed.credential_id`,
			[channelId, workspaceId],
		);
		return result.rows[0];
	});
	if (!removed) throw new ChannelNotFoundError();

	const base = {
		provider: removed.provider,
		credentialId: removed.credential_id,
		channelId,
		workspaceId,
		...(requestId ? { requestId } : {}),
	};
	logConnectEvent("channel_disconnected", base);
	try {
		await releaseCredentialLater(workspaceId, removed.credential_id);
	} catch {
		logConnectEvent("credential_release_not_started", {
			...base,
			reason: "start_failed",
		});
	}
	return { credentialId: removed.credential_id };
}
