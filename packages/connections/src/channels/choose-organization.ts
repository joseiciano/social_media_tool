import { withTransaction } from "@app/db";
import { z } from "zod";
import { getBufferChannels } from "../buffer/get-buffer-channels";
import { readPlanLimits } from "../buffer/plan-limits";
import type { CredentialDeps } from "../credentials/with-channel-credential";
import { startCredentialExpiryCheck } from "../jobs/credential-expiry-start";
import { logConnectEvent } from "../oauth/log";
import { offerAccounts } from "../oauth/offer-accounts";
import type { ConnectOutcome } from "../oauth/result-codes";
import { getAdapter } from "../registry";
import { takeChoice } from "../stores/account-choice-store";
import {
	lockCredential,
	writeCredentialSecret,
} from "../stores/credential-store";
import {
	ChoiceNotFoundError,
	InvalidChoiceSelectionError,
} from "../stores/errors";

export const ChooseOrganizationInput = z.object({
	choiceId: z.uuid(),
	organizationId: z.string().min(1).max(200),
});

export type ChooseOrganizationResult = {
	/** The new choice with the organization's channels for the platform, or null when none can be shown. */
	choiceId: string | null;
	/** Why there is no new choice: `already_connected` or `no_accounts`. */
	code: ConnectOutcome["code"] | null;
};

/**
 * The first step of "Through Buffer" with several Buffer organizations: the user picked one.
 * The picked choice is used up, `adapter.selectOrganization` runs under the credential's row lock
 * (`FOR UPDATE`) and its secret is stored, then the organization's channels for the choice's
 * platform go into a new choice. Any failure rolls the first choice back. Needs a DB scope.
 */
export async function chooseOrganization(input: {
	deps: CredentialDeps;
	workspaceId: string;
	userId: string;
	choiceId: string;
	organizationId: string;
}): Promise<ChooseOrganizationResult> {
	const { deps, workspaceId } = input;
	const adapter = getAdapter("buffer", deps.env);
	if (!adapter.selectOrganization) throw new InvalidChoiceSelectionError();
	const selectOrganization = adapter.selectOrganization.bind(adapter);
	const now = deps.now ?? (() => new Date());

	const picked = await withTransaction(async (tx) => {
		const choice = await takeChoice(
			tx,
			workspaceId,
			input.userId,
			input.choiceId,
		);
		if (!choice) throw new ChoiceNotFoundError();
		const organization = choice.candidates.find(
			(candidate) =>
				candidate.vendorChannelId === input.organizationId &&
				candidate.platform === null &&
				!candidate.disabledReason,
		);
		if (!organization || !choice.platform)
			throw new InvalidChoiceSelectionError();
		const locked = await lockCredential(tx, {
			keyRing: deps.keyRing,
			workspaceId,
			credentialId: choice.credentialId,
			secretSchema: adapter.secretSchema,
		});
		const secret = await selectOrganization(
			{
				env: deps.env,
				fetch: deps.fetch ?? fetch,
				log: () => undefined,
				now,
			},
			locked.cred,
			organization.externalAccountId,
		);
		const version = await writeCredentialSecret(tx, {
			keyRing: deps.keyRing,
			workspaceId,
			credentialId: choice.credentialId,
			secret,
		});
		return {
			...choice,
			version,
			accessExpiresAt: locked.cred.accessExpiresAt,
			refreshExpiresAt: locked.cred.refreshExpiresAt,
		};
	});
	await startCredentialExpiryCheck({
		workspaceId,
		credentialId: picked.credentialId,
		version: picked.version,
		provider: "buffer",
		accessExpiresAt: picked.accessExpiresAt,
		refreshExpiresAt: picked.refreshExpiresAt,
		canRefresh: adapter.capabilities.refresh,
		...(deps.requestId ? { requestId: deps.requestId } : {}),
		now,
	});

	logConnectEvent("organization_selected", {
		provider: "buffer",
		credentialId: picked.credentialId,
		workspaceId,
		...(deps.requestId ? { requestId: deps.requestId } : {}),
	});
	const platform = picked.platform;
	if (!platform) throw new InvalidChoiceSelectionError();
	// The pick is already saved. A vendor failure now leaves the user to press "Through Buffer" again, which resumes with the saved organization.
	try {
		const listed = await getBufferChannels(deps, workspaceId, platform);
		if (!listed) return { choiceId: null, code: "no_accounts" };
		await readPlanLimits(deps, workspaceId);
		const offered = await offerAccounts({
			workspaceId,
			userId: input.userId,
			credentialId: listed.credentialId,
			profileId: picked.profileId,
			platform,
			candidates: listed.accounts,
			viaBuffer: true,
			provider: "buffer",
		});
		if (offered.kind === "failed")
			return { choiceId: null, code: offered.code };
		return {
			choiceId: offered.extra.choiceId ?? null,
			code: offered.extra.choiceId ? null : offered.code,
		};
	} catch {
		return { choiceId: null, code: "failed" };
	}
}
