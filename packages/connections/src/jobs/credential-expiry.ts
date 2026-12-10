import { withStepDb } from "@app/db";
import { defineJob, type JobContext } from "@app/jobs";
import type { AdapterCtx } from "../contract/types";
import { REFRESH_TIMEOUT_MS, refreshCredential } from "../credentials/refresh";
import { expiresWithinWarning } from "../credentials/sign-in-expiry";
import { createKeyRing } from "../crypto/key-ring";
import { PermanentError, ReconnectNeededError } from "../errors";
import { logConnectEvent } from "../oauth/log";
import { getAdapter } from "../registry";
import {
	getCredentialProvider,
	getCredentialVersionStatus,
} from "../stores/credential-store";
import {
	CREDENTIAL_EXPIRY_JOB_TYPE,
	CredentialExpiryPayload,
} from "./credential-expiry-start";

export {
	CREDENTIAL_EXPIRY_JOB_TYPE,
	CredentialExpiryPayload,
	credentialExpiryJobId,
	startCredentialExpiryCheck,
} from "./credential-expiry-start";

function dbConfig(env: Env) {
	return { connectionString: env.DATABASE_URL, wsProxy: env.DB_WS_PROXY };
}

type RefreshOutcome =
	| "no_refresh"
	| "done"
	| "stale"
	| "reconnect_needed"
	| "refused";

/**
 * The version to refresh, or null when this check is stale. The payload's version is current, or
 * older while the end has not moved (a refresh on use bumps the version but starts no new check):
 * then this check is still the one for that end, and it runs when the end is within 7 days.
 */
async function versionToRefresh(
	payload: CredentialExpiryPayload,
	now: Date,
): Promise<number | null> {
	const current = await getCredentialVersionStatus(
		payload.workspaceId,
		payload.credentialId,
	);
	if (current?.status !== "active") return null;
	if (current.version === payload.version) return current.version;
	if (
		current.version > payload.version &&
		expiresWithinWarning(current.refreshExpiresAt, now)
	) {
		return current.version;
	}
	return null;
}

/**
 * Refresh now through the locked refresh path. It writes the new tokens (the vendor may rotate the
 * refresh token), and that write starts the next check only when it moved the end later.
 * A sign-in that ended or a refusal for good leaves the credential as the refresh path marked it.
 */
export async function refreshForExpiry(
	payload: CredentialExpiryPayload,
	ctx: Pick<JobContext, "env" | "jobId" | "log">,
	adapterOf: typeof getAdapter = getAdapter,
): Promise<{ outcome: RefreshOutcome }> {
	const { env } = ctx;
	const version = await versionToRefresh(payload, new Date());
	if (version === null) return { outcome: "stale" };
	const provider = await getCredentialProvider(
		payload.workspaceId,
		payload.credentialId,
	);
	if (!provider) return { outcome: "stale" };
	const adapter = adapterOf(provider, env);
	// A provider that cannot refresh gets no vendor call: the banner shows the date.
	if (!adapter.capabilities.refresh || !adapter.refresh) {
		return { outcome: "no_refresh" };
	}
	const previousKey = (env as Env & { TOKEN_ENCRYPTION_KEY_PREVIOUS?: string })
		.TOKEN_ENCRYPTION_KEY_PREVIOUS;
	const keyRing = await createKeyRing({
		current: env.TOKEN_ENCRYPTION_KEY,
		...(previousKey ? { previous: previousKey } : {}),
	});
	const adapterCtx: AdapterCtx = {
		env,
		fetch: globalThis.fetch.bind(globalThis),
		log: (msg, fields) => ctx.log(msg, fields),
		now: () => new Date(),
	};
	try {
		await refreshCredential({
			adapter,
			ctx: adapterCtx,
			keyRing,
			channel: { provider, workspaceId: payload.workspaceId },
			credentialId: payload.credentialId,
			timeoutMs: REFRESH_TIMEOUT_MS,
			logIds: { jobId: ctx.jobId },
			force: { version },
		});
		return { outcome: "done" };
	} catch (error) {
		if (error instanceof ReconnectNeededError) {
			return { outcome: "reconnect_needed" };
		}
		if (error instanceof PermanentError) {
			logConnectEvent("refresh_failed", {
				provider,
				credentialId: payload.credentialId,
				workspaceId: payload.workspaceId,
				jobId: ctx.jobId,
				reason: error.name,
			});
			return { outcome: "refused" };
		}
		throw error;
	}
}

/**
 * Seven days before a sign-in ends for good, tries to refresh it. A refresh that moves the end
 * later starts the next check (through the token write) and nothing shows; otherwise the Channels
 * banner shows the date. It never polls: it exists once per credential version.
 */
export const credentialExpiryJob = defineJob({
	type: CREDENTIAL_EXPIRY_JOB_TYPE,
	schema: CredentialExpiryPayload,
	workspaceIdOf: (payload) => payload.workspaceId,
	isCurrent: (payload, ctx) =>
		withStepDb(
			dbConfig(ctx.env),
			async () => (await versionToRefresh(payload, new Date())) !== null,
		),
	run: async (payload, ctx) => {
		const result = await ctx.step("refresh", () =>
			withStepDb(dbConfig(ctx.env), () => refreshForExpiry(payload, ctx)),
		);
		ctx.log("credential_expiry_checked", {
			credentialId: payload.credentialId,
			outcome: result.outcome,
		});
	},
});
