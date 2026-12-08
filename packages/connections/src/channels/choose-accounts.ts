import { withTransaction } from "@app/db";
import { z } from "zod";
import type { ChannelRef } from "../contract/types";
import { logConnectEvent } from "../oauth/log";
import { takeChoice } from "../stores/account-choice-store";
import { createChannel, logChannelCreated } from "../stores/channel-store";
import {
	ChoiceNotFoundError,
	InvalidChoiceSelectionError,
} from "../stores/errors";

export const ChooseAccountsInput = z.object({
	choiceId: z.uuid(),
	vendorChannelIds: z.array(z.string().min(1).max(200)).min(1).max(50),
});
export type ChooseAccountsInput = z.infer<typeof ChooseAccountsInput>;

/**
 * Create the chosen accounts as channels in the profile the choice was made for, and delete the
 * choice, in one transaction. Every id must be one of the stored candidates and must not have a
 * `disabledReason`; any other id, or a choice of another user or workspace, creates nothing.
 * Needs a DB scope.
 */
export async function chooseAccounts(input: {
	workspaceId: string;
	userId: string;
	choiceId: string;
	vendorChannelIds: string[];
	requestId?: string;
}): Promise<ChannelRef[]> {
	const { workspaceId } = input;
	const wanted = new Set(input.vendorChannelIds);
	if (wanted.size === 0) throw new InvalidChoiceSelectionError();

	const created = await withTransaction(async (tx) => {
		const choice = await takeChoice(
			tx,
			workspaceId,
			input.userId,
			input.choiceId,
		);
		if (!choice) throw new ChoiceNotFoundError();
		const chosen = choice.candidates.filter((candidate) =>
			wanted.has(candidate.vendorChannelId),
		);
		const everyIdKnown = chosen.length === wanted.size;
		const everyIdUsable = chosen.every(
			(candidate) => !candidate.disabledReason && candidate.platform !== null,
		);
		if (!everyIdKnown || !everyIdUsable)
			throw new InvalidChoiceSelectionError();

		const channels: ChannelRef[] = [];
		for (const candidate of chosen) {
			if (!candidate.platform) throw new InvalidChoiceSelectionError();
			channels.push(
				await createChannel(
					workspaceId,
					{
						profileId: choice.profileId,
						platform: candidate.platform,
						externalAccountId: candidate.externalAccountId,
						handle: candidate.handle,
						displayName: candidate.displayName,
						publishVia: "api",
						credentialId: choice.credentialId,
						vendorChannelId: candidate.vendorChannelId,
					},
					tx,
				),
			);
		}
		return { channels, credentialId: choice.credentialId };
	});

	for (const channel of created.channels) {
		logChannelCreated(workspaceId, channel.id, {
			publishVia: channel.publishVia,
			platform: channel.platform,
		});
		logConnectEvent("channel_connected", {
			provider: channel.provider,
			credentialId: created.credentialId,
			channelId: channel.id,
			workspaceId,
			...(input.requestId ? { requestId: input.requestId } : {}),
		});
	}
	return created.channels;
}
