import type { CredentialDeps } from "../credentials/with-channel-credential";
import { getChannelExternalAccountId } from "../stores/channel-store";
import { getBufferChannels } from "./get-buffer-channels";

export type BufferMatch = {
	vendorChannelId: string;
	handle: string;
	displayName: string;
};

/**
 * The Buffer channels that name the same platform account as this channel: Buffer's `serviceId`
 * (our `external_account_id` for a Buffer channel) equals the channel's `external_account_id`.
 * Handles never decide. Null when the workspace has no active Buffer credential; an empty list
 * when none matches. A channel of another workspace is `ChannelNotFoundError`. Needs a DB scope.
 */
export async function findBufferMatches(
	deps: CredentialDeps,
	workspaceId: string,
	channelId: string,
): Promise<BufferMatch[] | null> {
	const channel = await getChannelExternalAccountId(workspaceId, channelId);
	const listed = await getBufferChannels(deps, workspaceId, channel.platform);
	if (!listed) return null;
	return listed.accounts
		.filter(
			(account) =>
				account.platform === channel.platform &&
				account.externalAccountId === channel.externalAccountId,
		)
		.map((account) => ({
			vendorChannelId: account.vendorChannelId,
			handle: account.handle,
			displayName: account.displayName,
		}));
}
