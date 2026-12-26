import { withTransaction } from "@app/db";
import { bufferSwitchPlatforms } from "../buffer/switch-platforms";
import {
	credentialUnused,
	moveToProfile,
	startRelease,
} from "../channels/update-channel";
import type { ProviderAdapter } from "../contract/adapter";
import type { AccountCandidate, AdapterCtx, Cred } from "../contract/types";
import type { KeyRing } from "../crypto/key-ring";
import { isTypedError } from "../errors";
import { startCredentialExpiryCheck } from "../jobs/credential-expiry-start";
import {
	getChannel,
	getChannelExternalAccountId,
} from "../stores/channel-store";
import { upsertCredential } from "../stores/credential-store";
import {
	ChannelNotFoundError,
	ChannelProfileNotFoundError,
} from "../stores/errors";
import { releaseAbandonedLater } from "./abandoned-release";
import type { OauthAttempt } from "./attempt-store";
import { logConnectEvent } from "./log";
import { type ReconnectResult, wrongAccount } from "./reconnect";
import { StagedSwitch } from "./staged-changes";
import { redirectUriFor } from "./start-authorization";

/**
 * Finish a `switch_to_api` sign-in (a Buffer channel moves to the platform API). The signed-in
 * account must be the channel's own account: the platform account ids the sign-in can post as must
 * include the channel's `external_account_id`. A different account changes nothing. A matching one
 * stores the platform credential, then in one transaction points the channel at it with the
 * staged changes, and starts the release of the Buffer credential when no channel uses it.
 */
export async function completeSwitchToApi(input: {
	env: Env;
	keyRing: KeyRing;
	session: { userId: string; workspaceId: string };
	adapter: ProviderAdapter;
	attempt: OauthAttempt;
	params: URLSearchParams;
	ctx: AdapterCtx;
	requestId: string;
}): Promise<ReconnectResult> {
	const { adapter, attempt, ctx, session, requestId } = input;
	const failed = (
		code: "invalid_request" | "failed",
		reason: string,
	): ReconnectResult => ({ kind: "failed", code, reason });
	const staged = StagedSwitch.safeParse(attempt.stagedChanges ?? {});
	if (!attempt.channelId || !staged.success)
		return failed("invalid_request", "attempt");

	let channel: Awaited<ReturnType<typeof getChannel>>;
	let externalAccountId: string;
	try {
		channel = await getChannel(session.workspaceId, attempt.channelId);
		externalAccountId = (
			await getChannelExternalAccountId(session.workspaceId, channel.id)
		).externalAccountId;
	} catch (error) {
		if (error instanceof ChannelNotFoundError) {
			return failed("invalid_request", "channel_gone");
		}
		throw error;
	}
	if (
		channel.publishVia !== "buffer" ||
		adapter.id !== channel.platform ||
		!adapter.platforms.includes(channel.platform) ||
		!bufferSwitchPlatforms(input.env).includes(channel.platform)
	) {
		return failed("invalid_request", "not_switchable");
	}

	let credential: Awaited<
		ReturnType<ProviderAdapter["completeAuthorization"]>
	>["credential"];
	let candidates: AccountCandidate[];
	try {
		({ credential } = await adapter.completeAuthorization(ctx, {
			redirectUri: redirectUriFor(input.env, adapter.id),
			params: input.params,
			pending: attempt.pending,
		}));
		const unsaved: Cred<unknown> = {
			...credential,
			credentialId: crypto.randomUUID(),
			workspaceId: session.workspaceId,
		};
		candidates = await adapter.listAccounts(ctx, unsaved, channel.platform);
	} catch (error) {
		return failed(
			"failed",
			isTypedError(error) ? error.name : "unexpected_error",
		);
	}

	const own = candidates.find(
		(candidate) => candidate.externalAccountId === externalAccountId,
	);
	if (!own) {
		return wrongAccount({
			keyRing: input.keyRing,
			session,
			adapter,
			credential,
			ctx,
			channelId: channel.id,
			platform: channel.platform,
			requestId,
		});
	}

	let credentialId = "";
	let credentialVersion = 0;
	let applied: { changed: string[]; freedCredentialId: string | null };
	try {
		// A release job started by an earlier change can delete the stored credential between the
		// upsert and the transaction (nothing uses it yet): store it again once.
		applied = await retryOnce(async () => {
			const stored = await upsertCredential({
				keyRing: input.keyRing,
				workspaceId: session.workspaceId,
				provider: adapter.id,
				credential,
			});
			credentialId = stored.id;
			credentialVersion = stored.version;
			return withTransaction(async (tx) => {
				const found = await tx.query<{
					profile_id: string;
					credential_id: string;
					publish_via: string;
				}>(
					`SELECT profile_id, credential_id, publish_via FROM channel
				WHERE id = $1 AND workspace_id = $2 FOR UPDATE`,
					[channel.id, session.workspaceId],
				);
				const row = found.rows[0];
				if (!row) throw new ChannelNotFoundError();
				if (row.publish_via !== "buffer") throw new ChannelNotFoundError();
				const changed = ["publish_via"];
				if (staged.data.profileId !== undefined) {
					const moved = await moveToProfile(tx, {
						workspaceId: session.workspaceId,
						channelId: channel.id,
						profileId: staged.data.profileId,
						currentProfileId: row.profile_id,
					});
					if (moved) changed.push("profile_id");
				}
				await tx.query(
					`UPDATE channel SET publish_via = 'api', credential_id = $1, vendor_channel_id = $2,
					updated_at = now()
				WHERE id = $3 AND workspace_id = $4`,
					[credentialId, own.vendorChannelId, channel.id, session.workspaceId],
				);
				const unused = await credentialUnused(tx, {
					workspaceId: session.workspaceId,
					credentialId: row.credential_id,
				});
				return {
					changed,
					freedCredentialId: unused ? row.credential_id : null,
				};
			});
		});
	} catch (error) {
		if (
			error instanceof ChannelNotFoundError ||
			error instanceof ChannelProfileNotFoundError
		) {
			return failed("invalid_request", "channel_changed");
		}
		return failed("failed", "switch_not_applied");
	}

	const base = {
		provider: adapter.id,
		workspaceId: session.workspaceId,
		requestId,
	};
	logConnectEvent("authorization_completed", {
		...base,
		credentialId,
		channelId: channel.id,
	});
	// After every intent, a credential no channel uses is released one hour later.
	await releaseAbandonedLater({
		workspaceId: session.workspaceId,
		credentialId,
		provider: adapter.id,
		requestId,
	});
	await startCredentialExpiryCheck({
		workspaceId: session.workspaceId,
		credentialId,
		version: credentialVersion,
		provider: adapter.id,
		accessExpiresAt: credential.accessExpiresAt,
		refreshExpiresAt: credential.refreshExpiresAt,
		canRefresh: adapter.capabilities.refresh,
		requestId,
	});
	logConnectEvent("channel_changed", {
		...base,
		credentialId,
		channelId: channel.id,
		changedFields: applied.changed,
	});
	if (applied.freedCredentialId) {
		await startRelease({
			workspaceId: session.workspaceId,
			credentialId: applied.freedCredentialId,
			provider: "buffer",
			channelId: channel.id,
			requestId,
		});
	}
	return {
		kind: "done",
		outcome: {
			code: "switched_to_api",
			provider: adapter.id,
			channelId: channel.id,
		},
	};
}

async function retryOnce<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (
			error instanceof ChannelNotFoundError ||
			error instanceof ChannelProfileNotFoundError
		) {
			throw error;
		}
		return run();
	}
}
