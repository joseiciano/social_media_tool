import { getDb } from "@app/db";
import type { ProviderAdapter } from "../contract/adapter";
import type { AdapterCtx, ChannelRef, Cred } from "../contract/types";
import type { KeyRing } from "../crypto/key-ring";
import { ReconnectNeededError } from "../errors";
import { getAdapter } from "../registry";
import { getChannel } from "../stores/channel-store";
import {
	getChannelCredentialRef,
	getCredential,
	markReconnectNeeded,
	touchLastUsed,
} from "../stores/credential-store";
import {
	expiresSoon,
	logReconnectNeeded,
	REFRESH_TIMEOUT_MS,
	refreshCredential,
	windowOf,
} from "./refresh";

export type CredentialDeps = {
	env: Env;
	keyRing: KeyRing;
	/** Vendor HTTP goes through this. Default: the global `fetch`. */
	fetch?: typeof fetch;
	now?: () => Date;
	/** Default 15 seconds. */
	refreshTimeoutMs?: number;
	requestId?: string;
	jobId?: string;
};

export type CredentialOptions = {
	/** Refresh when the token ends within this time. Default 5 minutes; at most 30 minutes. */
	minValidityMs?: number;
};

export type CredentialUse<T> = (
	adapter: ProviderAdapter,
	cred: Cred<unknown>,
	channel: ChannelRef,
	ctx: AdapterCtx,
) => Promise<T>;

function needsSignIn(): ReconnectNeededError {
	return new ReconnectNeededError({
		message: "The credential needs a new sign-in.",
	});
}

/**
 * Run `fn` with a working access token for one channel. A token that expires within 5 minutes is
 * refreshed first, once, even for concurrent callers (`options.minValidityMs` changes the 5 minutes). A revoked sign-in marks the credential
 * `reconnect_needed`; the next call throws `ReconnectNeededError` before any vendor call.
 * Needs a DB scope (request or step).
 */
export async function withChannelCredential<T>(
	deps: CredentialDeps,
	channelId: string,
	workspaceId: string,
	fn: CredentialUse<T>,
	options: CredentialOptions = {},
): Promise<T> {
	const window = windowOf(options.minValidityMs);
	const now = deps.now ?? (() => new Date());
	const logIds = {
		...(deps.requestId ? { requestId: deps.requestId } : {}),
		...(deps.jobId ? { jobId: deps.jobId } : {}),
	};
	const channel = await getChannel(workspaceId, channelId);
	const { credentialId, status } = await getChannelCredentialRef(
		workspaceId,
		channelId,
	);
	if (status === "reconnect_needed") throw needsSignIn();
	const adapter = getAdapter(channel.provider, deps.env);
	const ctx: AdapterCtx = {
		env: deps.env,
		fetch: deps.fetch ?? fetch,
		log: (msg, fields) =>
			console.log(
				JSON.stringify({
					level: "info",
					msg,
					provider: channel.provider,
					channelId,
					workspaceId,
					...fields,
				}),
			),
		now,
	};
	let cred: Cred<unknown> = await getCredential({
		keyRing: deps.keyRing,
		workspaceId,
		credentialId,
		secretSchema: adapter.secretSchema,
	});
	if (expiresSoon(cred, now(), window)) {
		cred = await refreshCredential({
			adapter,
			ctx,
			keyRing: deps.keyRing,
			channel,
			credentialId,
			timeoutMs: deps.refreshTimeoutMs ?? REFRESH_TIMEOUT_MS,
			logIds,
			minValidityMs: window,
		});
	}
	let value: T;
	try {
		value = await fn(adapter, cred, channel, ctx);
	} catch (error) {
		if (error instanceof ReconnectNeededError) {
			try {
				await markReconnectNeeded(getDb(), {
					workspaceId,
					credentialId,
					reason: "access removed",
				});
				logReconnectNeeded({ channel, credentialId, logIds }, "access removed");
			} catch {
				// The vendor's ReconnectNeededError is the answer; a failed mark must not hide it.
			}
		}
		throw error;
	}
	await touchLastUsed(workspaceId, credentialId);
	return value;
}
