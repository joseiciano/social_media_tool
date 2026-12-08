import type { Cred, PlatformId, ProviderId } from "../contract/types";
import type { KeyRing } from "../crypto/key-ring";
import { isTypedError } from "../errors";
import { getAdapter, UnknownProviderError } from "../registry";
import {
	createChoice,
	deleteExpiredChoices,
} from "../stores/account-choice-store";
import { createChannel, findConnectedAccounts } from "../stores/channel-store";
import { upsertCredential } from "../stores/credential-store";
import { DuplicateChannelError } from "../stores/errors";
import { releaseAbandonedLater } from "./abandoned-release";
import { consumeAttempt, type OauthAttempt } from "./attempt-store";
import { logConnectEvent } from "./log";
import { completeReconnect } from "./reconnect";
import {
	type ConnectOutcome,
	ProviderIdSchema,
	resultLocation,
} from "./result-codes";
import { redirectUriFor } from "./start-authorization";

export type CallbackResult = { location: string; outcome: ConnectOutcome };

/**
 * Finish a sign-in. When several accounts remain it stores an `account_choice` and the location is `/channels?choice=<id>`. The state works once: the attempt is deleted before any other check. It must
 * belong to this user, workspace and provider and be younger than its expiry. The result is always
 * a `/channels` location with a result code.
 */
export async function completeCallback(input: {
	env: Env;
	keyRing: KeyRing;
	session: { userId: string; workspaceId: string };
	provider: string;
	params: URLSearchParams;
	requestId: string;
	fetch?: typeof fetch;
}): Promise<CallbackResult> {
	const { env, session, requestId } = input;
	const known = ProviderIdSchema.safeParse(input.provider);
	const provider: ProviderId | undefined = known.success
		? known.data
		: undefined;
	const done = (
		code: ConnectOutcome["code"],
		extra: Partial<ConnectOutcome> = {},
	): CallbackResult => {
		const outcome: ConnectOutcome = {
			code,
			...(provider ? { provider } : {}),
			...extra,
		};
		return { location: resultLocation(outcome), outcome };
	};
	const fail = (code: ConnectOutcome["code"], reason: string) => {
		logConnectEvent("authorization_failed", {
			provider,
			workspaceId: session.workspaceId,
			requestId,
			reason,
		});
		return done(code);
	};

	const state = input.params.get("state");
	if (!state || state.length > 512) return fail("expired", "missing_state");

	let attempt: OauthAttempt | null;
	try {
		attempt = await consumeAttempt({ keyRing: input.keyRing, state });
	} catch {
		return fail("failed", "attempt_unreadable");
	}
	if (
		!attempt ||
		attempt.userId !== session.userId ||
		attempt.workspaceId !== session.workspaceId ||
		attempt.provider !== input.provider ||
		attempt.expiresAt.getTime() <= Date.now()
	) {
		return fail("expired", "state_rejected");
	}

	let adapter: ReturnType<typeof getAdapter>;
	try {
		adapter = getAdapter(input.provider, env);
	} catch (error) {
		if (error instanceof UnknownProviderError) {
			return fail("not_configured", "unknown_provider");
		}
		throw error;
	}
	if (!adapter.isConfigured(env))
		return fail("not_configured", "not_configured");

	if (input.params.get("error")) {
		logConnectEvent("authorization_cancelled", {
			provider: adapter.id,
			workspaceId: session.workspaceId,
			requestId,
		});
		return done("cancelled");
	}

	if (attempt.intent === "reconnect") {
		const reconnect = await completeReconnect({
			env,
			keyRing: input.keyRing,
			session,
			adapter,
			attempt,
			params: input.params,
			ctx: {
				env,
				fetch: input.fetch ?? globalThis.fetch.bind(globalThis),
				log: () => undefined,
				now: () => new Date(),
			},
			requestId,
		});
		if (reconnect.kind === "failed")
			return fail(reconnect.code, reconnect.reason);
		const { outcome } = reconnect;
		return { location: resultLocation(outcome), outcome };
	}
	if (attempt.intent !== "connect") return fail("invalid_request", "intent");
	const platform = attempt.platform as PlatformId | null;
	if (!attempt.profileId || !platform)
		return fail("invalid_request", "attempt");

	const ctx = {
		env,
		fetch: input.fetch ?? globalThis.fetch.bind(globalThis),
		log: () => undefined,
		now: () => new Date(),
	};
	let credentialId: string;
	let candidates: Awaited<ReturnType<typeof adapter.listAccounts>>;
	try {
		const { credential } = await adapter.completeAuthorization(ctx, {
			redirectUri: redirectUriFor(env, adapter.id),
			params: input.params,
			pending: attempt.pending,
		});
		const stored = await upsertCredential({
			keyRing: input.keyRing,
			workspaceId: session.workspaceId,
			provider: adapter.id,
			credential,
		});
		credentialId = stored.id;
		logConnectEvent("authorization_completed", {
			provider: adapter.id,
			credentialId,
			workspaceId: session.workspaceId,
			requestId,
		});
		await releaseAbandonedLater({
			workspaceId: session.workspaceId,
			credentialId,
			provider: adapter.id,
			requestId,
		});
		const cred: Cred<unknown> = {
			...credential,
			credentialId,
			workspaceId: session.workspaceId,
		};
		candidates = await adapter.listAccounts(ctx, cred, platform);
	} catch (error) {
		return fail(
			"failed",
			isTypedError(error) ? error.name : "unexpected_error",
		);
	}

	const connected = await findConnectedAccounts(
		session.workspaceId,
		platform,
		candidates.map((candidate) => candidate.externalAccountId),
	);
	const connectedIds = new Set(connected.map((item) => item.externalAccountId));
	// Accounts already connected are left out. Accounts the vendor marks as unavailable stay in the list with their reason.
	const shown = candidates.filter(
		(candidate) => !connectedIds.has(candidate.externalAccountId),
	);
	const fresh = shown.filter((candidate) => !candidate.disabledReason);
	if (fresh.length === 0) {
		if (connected.length > 0) {
			return done("already_connected", { profileId: connected[0]?.profileId });
		}
		return fail("no_accounts", "no_accounts");
	}
	if (shown.length > 1) {
		try {
			await deleteExpiredChoices(session.workspaceId);
			const choiceId = await createChoice({
				workspaceId: session.workspaceId,
				userId: session.userId,
				credentialId,
				profileId: attempt.profileId,
				platform,
				candidates: shown,
			});
			return done("choose_accounts", { choiceId });
		} catch {
			return fail("failed", "choice_not_stored");
		}
	}
	const [account] = fresh;
	if (!account) return fail("no_accounts", "no_accounts");
	try {
		const channel = await createChannel(session.workspaceId, {
			profileId: attempt.profileId,
			platform: account.platform ?? platform,
			externalAccountId: account.externalAccountId,
			handle: account.handle,
			displayName: account.displayName,
			publishVia: "api",
			credentialId,
			vendorChannelId: account.vendorChannelId,
		});
		return finishConnected(channel.id);
	} catch (error) {
		if (error instanceof DuplicateChannelError) {
			const [again] = await findConnectedAccounts(
				session.workspaceId,
				platform,
				[account.externalAccountId],
			);
			return done("already_connected", { profileId: again?.profileId });
		}
		return fail("failed", "channel_not_created");
	}

	function finishConnected(channelId: string): CallbackResult {
		logConnectEvent("channel_connected", {
			provider: adapter.id,
			credentialId,
			channelId,
			workspaceId: session.workspaceId,
			requestId,
		});
		return done("connected");
	}
}
