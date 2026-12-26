import {
	JobAlreadyExistsError,
	JobRunAtTooFarError,
	startJob,
} from "@app/jobs";
import { z } from "zod";
import {
	EXPIRY_WARNING_MS,
	signInExpiresAt,
} from "../credentials/sign-in-expiry";
import { logConnectEvent } from "../oauth/log";

export const CREDENTIAL_EXPIRY_JOB_TYPE = "credential-expiry";

export const CredentialExpiryPayload = z.object({
	workspaceId: z.uuid(),
	credentialId: z.uuid(),
	version: z.number().int().min(1),
});
export type CredentialExpiryPayload = z.infer<typeof CredentialExpiryPayload>;

/** Instance id of one check: `credential-expiry-<credentialId>-v<version>`. One credential version has at most one instance. */
export function credentialExpiryJobId(
	credentialId: string,
	version: number,
): string {
	return `${CREDENTIAL_EXPIRY_JOB_TYPE}-${credentialId}-v${version}`;
}

/**
 * Start the expiry check for the tokens just written (credential `version`): it runs 7 days
 * before the sign-in ends for good. Nothing starts when the sign-in does not end, or when that
 * time has already passed (the Channels banner shows the date from then on, and a check that
 * could not move the end would only repeat). A failed start is logged and never fails the write.
 * The payload holds ids only, never a token.
 */
export async function startCredentialExpiryCheck(input: {
	workspaceId: string;
	credentialId: string;
	version: number;
	provider: string;
	accessExpiresAt: Date | null;
	refreshExpiresAt: Date | null;
	canRefresh: boolean;
	requestId?: string;
	jobId?: string;
	now?: () => Date;
}): Promise<void> {
	const now = (input.now ?? (() => new Date()))();
	const expiresAt = signInExpiresAt(input);
	if (!expiresAt) return;
	const runAt = new Date(expiresAt.getTime() - EXPIRY_WARNING_MS);
	if (runAt.getTime() <= now.getTime()) return;
	try {
		await startJob(
			CREDENTIAL_EXPIRY_JOB_TYPE,
			{
				workspaceId: input.workspaceId,
				credentialId: input.credentialId,
				version: input.version,
			},
			{ id: credentialExpiryJobId(input.credentialId, input.version), runAt },
		);
	} catch (error) {
		if (error instanceof JobAlreadyExistsError) return;
		logConnectEvent("credential_expiry_not_started", {
			provider: input.provider,
			credentialId: input.credentialId,
			workspaceId: input.workspaceId,
			...(input.requestId ? { requestId: input.requestId } : {}),
			...(input.jobId ? { jobId: input.jobId } : {}),
			reason:
				error instanceof JobRunAtTooFarError ? "too_far_ahead" : "start_failed",
		});
	}
}
