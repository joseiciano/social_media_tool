import type { ProviderAdapter } from "../contract/adapter";
import type {
	AccountCandidate,
	AdapterCtx,
	Cred,
	PlatformId,
} from "../contract/types";
import type { KeyRing } from "../crypto/key-ring";
import { isTypedError } from "../errors";
import { startCredentialExpiryCheck } from "../jobs/credential-expiry-start";
import { releaseCredentialLater } from "../jobs/credential-release";
import { getChannel } from "../stores/channel-store";
import {
	accountHasChannels,
	getChannelCredentialRef,
	getCredentialAccountId,
	upsertCredential,
} from "../stores/credential-store";
import {
	ChannelNotFoundError,
	CredentialNotFoundError,
} from "../stores/errors";
import { releaseAbandonedLater } from "./abandoned-release";
import type { OauthAttempt } from "./attempt-store";
import { logConnectEvent } from "./log";
import type { ConnectOutcome } from "./result-codes";
import { redirectUriFor } from "./start-authorization";

export type ReconnectResult =
	| { kind: "done"; outcome: ConnectOutcome }
	| { kind: "failed"; code: ConnectOutcome["code"]; reason: string };

/**
 * Finish a `reconnect` sign-in. The account check runs before any write: only a sign-in as the
 * vendor account already on the channel's credential replaces its tokens (same credential row,
 * `version` bumped, status `active`). The channel, its profile and its settings are not touched.
 * Another account changes no row; its authorization is revoked unless a channel already uses it.
 */
export async function completeReconnect(input: {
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
	const base = {
		provider: adapter.id,
		workspaceId: session.workspaceId,
		requestId,
	};
	if (!attempt.channelId) return failed("invalid_request", "attempt");

	let expectedAccountId: string;
	let channel: Awaited<ReturnType<typeof getChannel>>;
	try {
		channel = await getChannel(session.workspaceId, attempt.channelId);
		const ref = await getChannelCredentialRef(session.workspaceId, channel.id);
		expectedAccountId = await getCredentialAccountId(
			session.workspaceId,
			ref.credentialId,
		);
	} catch (error) {
		if (
			error instanceof ChannelNotFoundError ||
			error instanceof CredentialNotFoundError
		) {
			return failed("invalid_request", "channel_gone");
		}
		throw error;
	}
	if (channel.provider !== adapter.id) {
		return failed("invalid_request", "provider_mismatch");
	}
	const platform: PlatformId = channel.platform;

	let credential: Awaited<
		ReturnType<ProviderAdapter["completeAuthorization"]>
	>["credential"];
	try {
		({ credential } = await adapter.completeAuthorization(ctx, {
			redirectUri: redirectUriFor(input.env, adapter.id),
			params: input.params,
			pending: attempt.pending,
		}));
	} catch (error) {
		return failed(
			"failed",
			isTypedError(error) ? error.name : "unexpected_error",
		);
	}

	if (credential.externalAccountId === expectedAccountId) {
		try {
			const stored = await upsertCredential({
				keyRing: input.keyRing,
				workspaceId: session.workspaceId,
				provider: adapter.id,
				credential,
			});
			await startCredentialExpiryCheck({
				workspaceId: session.workspaceId,
				credentialId: stored.id,
				version: stored.version,
				provider: adapter.id,
				accessExpiresAt: credential.accessExpiresAt,
				refreshExpiresAt: credential.refreshExpiresAt,
				canRefresh: adapter.capabilities.refresh,
				requestId,
			});
			logConnectEvent("authorization_completed", {
				...base,
				credentialId: stored.id,
				channelId: channel.id,
			});
			logConnectEvent("credential_reconnect_cleared", {
				...base,
				credentialId: stored.id,
				channelId: channel.id,
			});
			await releaseAbandonedLater({
				workspaceId: session.workspaceId,
				credentialId: stored.id,
				provider: adapter.id,
				requestId,
			});
		} catch {
			return failed("failed", "credential_not_stored");
		}
		return {
			kind: "done",
			outcome: {
				code: "reconnected",
				provider: adapter.id,
				channelId: channel.id,
			},
		};
	}

	return wrongAccount({
		keyRing: input.keyRing,
		session,
		adapter,
		credential,
		ctx,
		channelId: channel.id,
		platform,
		requestId,
	});

	function failed(
		code: ConnectOutcome["code"],
		reason: string,
	): ReconnectResult {
		return { kind: "failed", code, reason };
	}
}

/**
 * The sign-in was a different account than the channel's. Nothing is stored for the channel: say
 * who signed in, then drop the new authorization (stored so the release job can find it, and
 * released now, unless a channel already uses that account).
 */
export async function wrongAccount(input: {
	keyRing: KeyRing;
	session: { userId: string; workspaceId: string };
	adapter: ProviderAdapter;
	credential: Parameters<typeof upsertCredential>[0]["credential"];
	ctx: AdapterCtx;
	channelId: string;
	platform: PlatformId;
	requestId: string;
}): Promise<ReconnectResult> {
	const { adapter, credential, ctx, session, requestId, channelId } = input;
	const base = {
		provider: adapter.id,
		workspaceId: session.workspaceId,
		requestId,
	};
	const unsaved: Cred<unknown> = {
		...credential,
		credentialId: crypto.randomUUID(),
		workspaceId: session.workspaceId,
	};
	let signedInAs = credential.externalAccountId;
	try {
		const candidates: AccountCandidate[] = await adapter.listAccounts(
			ctx,
			unsaved,
			input.platform,
		);
		const match =
			candidates.find(
				(candidate) =>
					candidate.externalAccountId === credential.externalAccountId,
			) ?? candidates[0];
		if (match) signedInAs = match.handle;
	} catch {
		// The handle falls back to the account id; the refusal does not depend on it.
	}
	try {
		if (
			!(await accountHasChannels(
				session.workspaceId,
				adapter.id,
				credential.externalAccountId,
			))
		) {
			const stored = await upsertCredential({
				keyRing: input.keyRing,
				workspaceId: session.workspaceId,
				provider: adapter.id,
				credential,
			});
			await releaseCredentialLater(session.workspaceId, stored.id);
		}
	} catch {
		logConnectEvent("credential_release_not_started", {
			...base,
			channelId,
			reason: "start_failed",
		});
	}
	logConnectEvent("authorization_failed", {
		...base,
		channelId,
		reason: "wrong_account",
	});
	return {
		kind: "done",
		outcome: {
			code: "wrong_account",
			provider: adapter.id,
			channelId,
			signedInAs,
		},
	};
}
