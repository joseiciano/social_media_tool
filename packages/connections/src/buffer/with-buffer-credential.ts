import { getDb } from "@app/db";
import type { ProviderAdapter } from "../contract/adapter";
import type { AdapterCtx, Cred } from "../contract/types";
import {
	expiresSoon,
	logReconnectNeeded,
	REFRESH_TIMEOUT_MS,
	refreshCredential,
} from "../credentials/refresh";
import type { CredentialDeps } from "../credentials/with-channel-credential";
import { ReconnectNeededError } from "../errors";
import { getAdapter } from "../registry";
import {
	getCredential,
	markReconnectNeeded,
	touchLastUsed,
} from "../stores/credential-store";

/**
 * Run `fn` with a working Buffer access token for the credential itself, for the time before it
 * has any channel (a sign-in waiting for its organization or channel pick). Refresh and
 * reconnect rules are the same as `withChannelCredential`. Needs a DB scope.
 */
export async function withBufferCredential<T>(
	deps: CredentialDeps,
	workspaceId: string,
	credentialId: string,
	fn: (
		adapter: ProviderAdapter,
		cred: Cred<unknown>,
		ctx: AdapterCtx,
	) => Promise<T>,
): Promise<T> {
	const now = deps.now ?? (() => new Date());
	const logIds = {
		...(deps.requestId ? { requestId: deps.requestId } : {}),
		...(deps.jobId ? { jobId: deps.jobId } : {}),
	};
	const adapter = getAdapter("buffer", deps.env);
	const ctx: AdapterCtx = {
		env: deps.env,
		fetch: deps.fetch ?? fetch,
		log: (msg, fields) =>
			console.log(
				JSON.stringify({
					level: "info",
					msg,
					provider: "buffer",
					credentialId,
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
	const subject = { provider: "buffer" as const, workspaceId };
	if (expiresSoon(cred, now())) {
		cred = await refreshCredential({
			adapter,
			ctx,
			keyRing: deps.keyRing,
			channel: subject,
			credentialId,
			timeoutMs: deps.refreshTimeoutMs ?? REFRESH_TIMEOUT_MS,
			logIds,
		});
	}
	let value: T;
	try {
		value = await fn(adapter, cred, ctx);
	} catch (error) {
		if (error instanceof ReconnectNeededError) {
			try {
				await markReconnectNeeded(getDb(), {
					workspaceId,
					credentialId,
					reason: "access removed",
				});
				logReconnectNeeded(
					{ channel: subject, credentialId, logIds },
					"access removed",
				);
			} catch {
				// The vendor's ReconnectNeededError is the answer; a failed mark must not hide it.
			}
		}
		throw error;
	}
	await touchLastUsed(workspaceId, credentialId);
	return value;
}
