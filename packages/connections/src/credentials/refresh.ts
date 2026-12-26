import { withTransaction } from "@app/db";
import type { ProviderAdapter } from "../contract/adapter";
import type { AdapterCtx, Cred, ProviderId } from "../contract/types";
import type { KeyRing } from "../crypto/key-ring";
import { ReconnectNeededError, RetryableError } from "../errors";
import { startCredentialExpiryCheck } from "../jobs/credential-expiry-start";
import { logConnectEvent } from "../oauth/log";
import {
	lockCredential,
	markReconnectNeeded,
	writeRefreshedCredential,
} from "../stores/credential-store";
import type { StatusReason } from "./status-reasons";

export const REFRESH_WINDOW_MS = 5 * 60 * 1000;
export const REFRESH_TIMEOUT_MS = 15_000;
/** The largest `minValidityMs` a caller may ask for. */
export const MAX_MIN_VALIDITY_MS = 30 * 60 * 1000;

/** A caller's `minValidityMs`, or the default window. A value that is not a positive number is the default. */
export function windowOf(minValidityMs: number | undefined): number {
	if (
		minValidityMs === undefined ||
		!Number.isFinite(minValidityMs) ||
		minValidityMs <= 0
	) {
		return REFRESH_WINDOW_MS;
	}
	return Math.max(
		REFRESH_WINDOW_MS,
		Math.min(minValidityMs, MAX_MIN_VALIDITY_MS),
	);
}

/** What a refresh log line needs. A credential with no channel (a Buffer sign-in before any pick) has no `id`. */
export type RefreshSubject = {
	id?: string;
	provider: ProviderId;
	workspaceId: string;
};

export type RefreshInput = {
	adapter: ProviderAdapter;
	ctx: AdapterCtx;
	keyRing: KeyRing;
	channel: RefreshSubject;
	credentialId: string;
	timeoutMs: number;
	logIds: { requestId?: string; jobId?: string };
	/**
	 * Refresh even when the access token is still good (the expiry check wants a fresh refresh
	 * expiry). Skipped when the credential has another `version` by the time the lock is held:
	 * someone refreshed or signed in again, so the check is stale.
	 */
	force?: { version: number };
	/** Refresh when the token ends within this time. Default `REFRESH_WINDOW_MS`. */
	minValidityMs?: number;
};

export function expiresSoon(
	cred: Cred<unknown>,
	now: Date,
	windowMs: number = REFRESH_WINDOW_MS,
): boolean {
	return (
		cred.accessExpiresAt !== null &&
		cred.accessExpiresAt.getTime() - now.getTime() <= windowMs
	);
}

function fieldsFor(input: RefreshInput) {
	return {
		provider: input.channel.provider,
		credentialId: input.credentialId,
		...(input.channel.id ? { channelId: input.channel.id } : {}),
		workspaceId: input.channel.workspaceId,
		...input.logIds,
	};
}

export function logReconnectNeeded(
	input: Pick<RefreshInput, "channel" | "credentialId" | "logIds">,
	reason: StatusReason,
): void {
	logConnectEvent("credential_reconnect_needed", {
		provider: input.channel.provider,
		credentialId: input.credentialId,
		...(input.channel.id ? { channelId: input.channel.id } : {}),
		workspaceId: input.channel.workspaceId,
		reason,
		...input.logIds,
	});
}

/** Runs `adapter.refresh` with `ctx.fetch` bound to a signal that aborts after `timeoutMs`. */
async function refreshWithTimeout(input: RefreshInput, cred: Cred<unknown>) {
	const refresh = input.adapter.refresh;
	if (!refresh) throw new ReconnectNeededError({ message: "No refresh" });
	const controller = new AbortController();
	const baseFetch = input.ctx.fetch;
	const ctx: AdapterCtx = {
		...input.ctx,
		fetch: ((request, init) =>
			baseFetch(request, {
				...init,
				signal: init?.signal
					? AbortSignal.any([init.signal, controller.signal])
					: controller.signal,
			})) as typeof fetch,
	};
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			controller.abort();
			reject(
				new RetryableError({
					message: "The token refresh timed out.",
					retryAfterSeconds: 30,
				}),
			);
		}, input.timeoutMs);
	});
	try {
		return await Promise.race([
			refresh.call(input.adapter, ctx, cred),
			timeout,
		]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Refresh under a row lock. A caller that waited on the lock finds the new token and uses it.
 * A `ReconnectNeededError` writes `reconnect_needed`, commits, then rethrows. This is the one
 * place a transaction stays open while a vendor is called.
 */
export async function refreshCredential(
	input: RefreshInput,
): Promise<Cred<unknown>> {
	const { adapter, keyRing, channel, credentialId } = input;
	const workspaceId = channel.workspaceId;
	let vendorRefreshed = false;
	let writtenVersion = 0;
	const before: { end: Date | null } = { end: null };
	let reconnect: ReconnectNeededError | undefined;
	let result: Cred<unknown> | undefined;
	let afterCommit: (() => void) | undefined;
	try {
		await withTransaction(async (tx) => {
			const locked = await lockCredential(tx, {
				keyRing,
				workspaceId,
				credentialId,
				secretSchema: adapter.secretSchema,
			});
			if (locked.status === "reconnect_needed") {
				reconnect = new ReconnectNeededError({
					message: "The credential needs a new sign-in.",
				});
				return;
			}
			const due = input.force
				? locked.version === input.force.version
				: expiresSoon(
						locked.cred,
						input.ctx.now(),
						windowOf(input.minValidityMs),
					);
			if (!due) {
				result = locked.cred;
				return;
			}
			const fail = async (
				error: ReconnectNeededError,
				reason: StatusReason,
			) => {
				await markReconnectNeeded(tx, { workspaceId, credentialId, reason });
				reconnect = error;
				afterCommit = () => {
					logConnectEvent("refresh_failed", {
						...fieldsFor(input),
						reason: "reconnect_needed",
					});
					logReconnectNeeded(input, reason);
				};
			};
			if (!adapter.capabilities.refresh || !adapter.refresh) {
				await fail(
					new ReconnectNeededError({
						message: "The provider cannot refresh the token.",
					}),
					"sign-in expired",
				);
				return;
			}
			let refreshed: Awaited<ReturnType<typeof refreshWithTimeout>>;
			try {
				refreshed = await refreshWithTimeout(input, locked.cred);
			} catch (error) {
				if (error instanceof ReconnectNeededError) {
					await fail(error, "sign-in expired");
					return;
				}
				logConnectEvent("refresh_failed", {
					...fieldsFor(input),
					reason: error instanceof Error ? error.name : "unknown",
				});
				throw error;
			}
			vendorRefreshed = true;
			before.end = locked.cred.refreshExpiresAt;
			writtenVersion = await writeRefreshedCredential(tx, {
				keyRing,
				workspaceId,
				credentialId,
				refreshed,
				scopes: locked.cred.scopes,
			});
			result = {
				...locked.cred,
				secret: refreshed.secret,
				accessExpiresAt: refreshed.accessExpiresAt,
				refreshExpiresAt: refreshed.refreshExpiresAt,
				scopes: refreshed.scopes ?? locked.cred.scopes,
			};
		});
	} catch (error) {
		if (vendorRefreshed) {
			logConnectEvent("refresh_failed", {
				...fieldsFor(input),
				reason: "commit_failed_new_token_lost",
			});
		}
		throw error;
	}
	afterCommit?.();
	if (reconnect) throw reconnect;
	if (!result) throw new ReconnectNeededError({ message: "No credential" });
	if (vendorRefreshed) {
		logConnectEvent("refresh_succeeded", fieldsFor(input));
		// Only a refresh that moved the end later starts the next check: the pending check for the
		// old version still runs (the job accepts an older version while the end is unchanged).
		const movedLater =
			result.refreshExpiresAt !== null &&
			(before.end === null ||
				result.refreshExpiresAt.getTime() > before.end.getTime());
		if (movedLater) {
			await startCredentialExpiryCheck({
				workspaceId,
				credentialId,
				version: writtenVersion,
				provider: channel.provider,
				accessExpiresAt: result.accessExpiresAt,
				refreshExpiresAt: result.refreshExpiresAt,
				canRefresh: true,
				...input.logIds,
				now: input.ctx.now,
			});
		}
	}
	return result;
}
