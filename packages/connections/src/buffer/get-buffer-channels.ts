import { z } from "zod";
import type { AccountCandidate, PlatformId } from "../contract/types";
import type { CredentialDeps } from "../credentials/with-channel-credential";
import { getActiveBufferCredential } from "../stores/credential-store";
import { withBufferCredential } from "./with-buffer-credential";

export const GetBufferChannelsInput = z.object({
	platform: z.enum(["linkedin", "x", "tiktok", "bluesky", "youtube", "fake"]),
});

export type BufferChannelList = {
	credentialId: string;
	/** Buffer channels of the credential's organization for the platform. With no organization chosen yet: the organizations (platform null). */
	accounts: AccountCandidate[];
};

/**
 * The active Buffer credential's channels for one platform, through the Buffer adapter. Null when
 * the workspace has no active Buffer credential. Channels of other platforms never come back.
 * Needs a DB scope.
 */
export async function getBufferChannels(
	deps: CredentialDeps,
	workspaceId: string,
	platform: PlatformId,
): Promise<BufferChannelList | null> {
	const credential = await getActiveBufferCredential(workspaceId);
	if (!credential) return null;
	const accounts = await withBufferCredential(
		deps,
		workspaceId,
		credential.id,
		(adapter, cred, ctx) => adapter.listAccounts(ctx, cred, platform),
	);
	return {
		credentialId: credential.id,
		accounts: accounts.filter(
			(account) => account.platform === null || account.platform === platform,
		),
	};
}
