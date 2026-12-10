import { readPlanLimits } from "../buffer/plan-limits";
import type { Cred, PlatformId, ProviderId } from "../contract/types";
import type { KeyRing } from "../crypto/key-ring";
import { isTypedError } from "../errors";
import { startCredentialExpiryCheck } from "../jobs/credential-expiry-start";
import { getAdapter, UnknownProviderError } from "../registry";
import { upsertCredential } from "../stores/credential-store";
import { releaseAbandonedLater } from "./abandoned-release";
import { consumeAttempt, type OauthAttempt } from "./attempt-store";
import { logConnectEvent } from "./log";
import { offerAccounts } from "./offer-accounts";
import { completeReconnect } from "./reconnect";
import {
	type ConnectOutcome,
	ProviderIdSchema,
	resultLocation,
} from "./result-codes";
import { redirectUriFor } from "./start-authorization";
import { completeSwitchToApi } from "./switch-to-api";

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
	if (attempt.intent === "switch_to_api") {
		const switched = await completeSwitchToApi({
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
		if (switched.kind === "failed") return fail(switched.code, switched.reason);
		const { outcome } = switched;
		return { location: resultLocation(outcome), outcome };
	}
	if (attempt.intent !== "connect" && attempt.intent !== "connect_buffer") {
		return fail("invalid_request", "intent");
	}
	if (attempt.intent === "connect_buffer" && adapter.id !== "buffer") {
		return fail("invalid_request", "intent");
	}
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
		await startCredentialExpiryCheck({
			workspaceId: session.workspaceId,
			credentialId,
			version: stored.version,
			provider: adapter.id,
			accessExpiresAt: credential.accessExpiresAt,
			refreshExpiresAt: credential.refreshExpiresAt,
			canRefresh: adapter.capabilities.refresh,
			requestId,
		});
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
		if (attempt.intent === "connect_buffer") {
			// Cache the plan limits now: a Buffer pick is refused while they are unknown.
			try {
				await readPlanLimits(
					{
						env,
						keyRing: input.keyRing,
						requestId,
						...(input.fetch ? { fetch: input.fetch } : {}),
					},
					session.workspaceId,
				);
			} catch {
				// A failed read leaves the cache empty; the pick then fails closed.
			}
		}
	} catch (error) {
		return fail(
			"failed",
			isTypedError(error) ? error.name : "unexpected_error",
		);
	}

	const offered = await offerAccounts({
		workspaceId: session.workspaceId,
		userId: session.userId,
		credentialId,
		profileId: attempt.profileId,
		platform,
		candidates,
		viaBuffer: attempt.intent === "connect_buffer",
		provider: adapter.id,
	});
	if (offered.kind === "failed") return fail(offered.code, offered.reason);
	if (offered.channelId) {
		logConnectEvent("channel_connected", {
			provider: adapter.id,
			credentialId,
			channelId: offered.channelId,
			workspaceId: session.workspaceId,
			requestId,
		});
	}
	return done(offered.code, offered.extra);
}
