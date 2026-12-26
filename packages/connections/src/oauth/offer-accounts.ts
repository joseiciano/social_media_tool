import type {
	AccountCandidate,
	PlatformId,
	ProviderId,
} from "../contract/types";
import {
	createChoice,
	deleteExpiredChoices,
} from "../stores/account-choice-store";
import { createChannel, findConnectedAccounts } from "../stores/channel-store";
import { DuplicateChannelError } from "../stores/errors";
import type { ConnectOutcome } from "./result-codes";

export type OfferResult =
	| {
			kind: "outcome";
			code: ConnectOutcome["code"];
			extra: Partial<ConnectOutcome>;
			/** Set when one channel was created. */
			channelId?: string;
	  }
	| { kind: "failed"; code: ConnectOutcome["code"]; reason: string };

/**
 * Turn the accounts a credential can post as into an outcome: left out are the ones already
 * connected; one direct account is connected at once; anything else (several accounts, a Buffer
 * list, Buffer organizations) is stored as an `account_choice` for the picker. Needs a DB scope.
 */
export async function offerAccounts(input: {
	workspaceId: string;
	userId: string;
	credentialId: string;
	profileId: string;
	platform: PlatformId;
	candidates: AccountCandidate[];
	/** True for the `connect_buffer` intent: the channels publish through Buffer and are always picked in the picker. */
	viaBuffer: boolean;
	provider: ProviderId;
}): Promise<OfferResult> {
	const { workspaceId, platform } = input;
	const connected = await findConnectedAccounts(
		workspaceId,
		platform,
		input.candidates.map((candidate) => candidate.externalAccountId),
	);
	const connectedIds = new Set(connected.map((item) => item.externalAccountId));
	// Accounts already connected are left out. Accounts the vendor marks as unavailable stay in the list with their reason.
	const shown = input.candidates.filter(
		(candidate) => !connectedIds.has(candidate.externalAccountId),
	);
	const fresh = shown.filter((candidate) => !candidate.disabledReason);
	if (fresh.length === 0) {
		if (connected.length > 0) {
			return {
				kind: "outcome",
				code: "already_connected",
				extra: { profileId: connected[0]?.profileId },
			};
		}
		return { kind: "failed", code: "no_accounts", reason: "no_accounts" };
	}
	const organizations = shown.some((candidate) => candidate.platform === null);
	if (shown.length > 1 || input.viaBuffer || organizations) {
		try {
			await deleteExpiredChoices(workspaceId);
			const choiceId = await createChoice({
				workspaceId,
				userId: input.userId,
				credentialId: input.credentialId,
				profileId: input.profileId,
				platform,
				candidates: shown,
			});
			return { kind: "outcome", code: "choose_accounts", extra: { choiceId } };
		} catch {
			return { kind: "failed", code: "failed", reason: "choice_not_stored" };
		}
	}
	const [account] = fresh;
	if (!account) {
		return { kind: "failed", code: "no_accounts", reason: "no_accounts" };
	}
	try {
		const channel = await createChannel(workspaceId, {
			profileId: input.profileId,
			platform: account.platform ?? platform,
			externalAccountId: account.externalAccountId,
			handle: account.handle,
			displayName: account.displayName,
			publishVia: "api",
			credentialId: input.credentialId,
			vendorChannelId: account.vendorChannelId,
		});
		return {
			kind: "outcome",
			code: "connected",
			extra: {},
			channelId: channel.id,
		};
	} catch (error) {
		if (error instanceof DuplicateChannelError) {
			const [again] = await findConnectedAccounts(workspaceId, platform, [
				account.externalAccountId,
			]);
			return {
				kind: "outcome",
				code: "already_connected",
				extra: { profileId: again?.profileId },
			};
		}
		return { kind: "failed", code: "failed", reason: "channel_not_created" };
	}
}
