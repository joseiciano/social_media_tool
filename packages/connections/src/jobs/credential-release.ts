import { withStepDb } from "@app/db";
import { defineJob, type JobContext, logJob, startJob } from "@app/jobs";
import { z } from "zod";
import type { AdapterCtx } from "../contract/types";
import { createKeyRing } from "../crypto/key-ring";
import {
	isTypedError,
	PermanentError,
	ReconnectNeededError,
	UnknownOutcomeError,
} from "../errors";
import { logConnectEvent } from "../oauth/log";
import { getAdapter } from "../registry";
import {
	deleteCredentialIfUnused,
	getCredential,
	getCredentialProvider,
	isCredentialUnused,
} from "../stores/credential-store";

export const CREDENTIAL_RELEASE_JOB_TYPE = "credential-release";

export const CredentialReleasePayload = z.object({
	workspaceId: z.uuid(),
	credentialId: z.uuid(),
});
export type CredentialReleasePayload = z.infer<typeof CredentialReleasePayload>;

/** Instance id of one release: `credential-release-<credentialId>-<unix ms>`. */
export function credentialReleaseJobId(
	credentialId: string,
	startedAtMs: number,
): string {
	return `${CREDENTIAL_RELEASE_JOB_TYPE}-${credentialId}-${startedAtMs}`;
}

/**
 * Start a release of one credential: now, or at `runAt`. The job does nothing unless the
 * credential still exists and no channel uses it, so starting it too often is harmless.
 * The payload holds ids only, never a token.
 */
export async function releaseCredentialLater(
	workspaceId: string,
	credentialId: string,
	options: { runAt?: Date } = {},
): Promise<{ id: string }> {
	return startJob(
		CREDENTIAL_RELEASE_JOB_TYPE,
		{ workspaceId, credentialId },
		{
			id: credentialReleaseJobId(credentialId, Date.now()),
			...(options.runAt ? { runAt: options.runAt } : {}),
		},
	);
}

function dbConfig(env: Env) {
	return { connectionString: env.DATABASE_URL, wsProxy: env.DB_WS_PROXY };
}

function logRelease(
	msg: "revoke_succeeded" | "revoke_failed",
	payload: CredentialReleasePayload,
	provider: string,
	jobId: string,
	reason?: string,
): void {
	logConnectEvent(msg, {
		provider,
		credentialId: payload.credentialId,
		workspaceId: payload.workspaceId,
		jobId,
		...(reason ? { reason } : {}),
	});
}

async function revokeAtProvider(
	payload: CredentialReleasePayload,
	ctx: JobContext,
): Promise<{ revoked: boolean }> {
	const { env } = ctx;
	const previousKey = (env as Env & { TOKEN_ENCRYPTION_KEY_PREVIOUS?: string })
		.TOKEN_ENCRYPTION_KEY_PREVIOUS;
	return withStepDb(dbConfig(env), async () => {
		const provider = await getCredentialProvider(
			payload.workspaceId,
			payload.credentialId,
		);
		if (!provider) return { revoked: false };
		// A channel may have started using the credential since `isCurrent`: never revoke it then.
		if (
			!(await isCredentialUnused(payload.workspaceId, payload.credentialId))
		) {
			return { revoked: false };
		}
		const adapter = getAdapter(provider, env);
		if (!adapter.capabilities.revoke || !adapter.revoke) {
			return { revoked: false };
		}
		const cred = await getCredential({
			keyRing: await createKeyRing({
				current: env.TOKEN_ENCRYPTION_KEY,
				...(previousKey ? { previous: previousKey } : {}),
			}),
			workspaceId: payload.workspaceId,
			credentialId: payload.credentialId,
			secretSchema: adapter.secretSchema,
		});
		const adapterCtx: AdapterCtx = {
			env,
			fetch: globalThis.fetch.bind(globalThis),
			log: (msg, fields) => ctx.log(msg, fields),
			now: () => new Date(),
		};
		try {
			await adapter.revoke(adapterCtx, cred);
		} catch (error) {
			// A permanent refusal, a sign-in that already ended and a lost reply all count as done.
			// A lost reply is never retried.
			if (
				error instanceof PermanentError ||
				error instanceof ReconnectNeededError ||
				error instanceof UnknownOutcomeError
			) {
				logRelease("revoke_failed", payload, provider, ctx.jobId, error.name);
				return { revoked: false };
			}
			logRelease(
				"revoke_failed",
				payload,
				provider,
				ctx.jobId,
				isTypedError(error) ? error.name : "unexpected_error",
			);
			throw error;
		}
		logRelease("revoke_succeeded", payload, provider, ctx.jobId);
		return { revoked: true };
	});
}

/**
 * Revokes a credential at its provider when the provider can, then deletes the row if no channel
 * uses it. It runs only while the credential exists and no channel uses it.
 */
export const credentialReleaseJob = defineJob({
	type: CREDENTIAL_RELEASE_JOB_TYPE,
	schema: CredentialReleasePayload,
	workspaceIdOf: (payload) => payload.workspaceId,
	isCurrent: (payload, ctx) =>
		withStepDb(dbConfig(ctx.env), () =>
			isCredentialUnused(payload.workspaceId, payload.credentialId),
		),
	run: async (payload, ctx) => {
		await ctx.step("revoke", () => revokeAtProvider(payload, ctx));
		const deleted = await ctx.step("delete", () =>
			withStepDb(dbConfig(ctx.env), async () => ({
				deleted: await deleteCredentialIfUnused(
					payload.workspaceId,
					payload.credentialId,
				),
			})),
		);
		logJob("info", "credential_released", ctx.jobId, {
			credentialId: payload.credentialId,
			deleted: deleted.deleted,
		});
	},
});
