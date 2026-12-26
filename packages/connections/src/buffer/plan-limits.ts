import type { CredentialDeps } from "../credentials/with-channel-credential";
import {
	countBufferChannels,
	getActiveBufferCredential,
	getCredentialVersion,
	writePlanLimits,
} from "../stores/credential-store";
import { withBufferCredential } from "./with-buffer-credential";

/** How long a read of the plan limits is reused (CON-011). */
export const PLAN_LIMITS_TTL_MS = 60 * 60 * 1000;

export type BufferUsage = { used: number; limit: number };

/**
 * The Buffer plan's channel limit of the workspace, or null when it has no active Buffer
 * credential. The vendor is asked at most once an hour: the result and its read time live on the
 * credential row. Needs a DB scope.
 */
export async function readPlanLimits(
	deps: CredentialDeps,
	workspaceId: string,
): Promise<{ channels: number } | null> {
	const credential = await getActiveBufferCredential(workspaceId);
	if (!credential) return null;
	const now = (deps.now ?? (() => new Date()))();
	if (
		credential.planLimits &&
		credential.planLimitsAt &&
		now.getTime() - credential.planLimitsAt.getTime() < PLAN_LIMITS_TTL_MS &&
		now.getTime() >= credential.planLimitsAt.getTime()
	) {
		return credential.planLimits;
	}
	const read = await withBufferCredential(
		deps,
		workspaceId,
		credential.id,
		async (adapter, cred, ctx) => {
			if (!adapter.planLimits) return null;
			const version = await getCredentialVersion(workspaceId, credential.id);
			return { limits: await adapter.planLimits(ctx, cred), version };
		},
	);
	if (!read) return null;
	await writePlanLimits(
		workspaceId,
		credential.id,
		read.limits,
		now,
		read.version,
	);
	return read.limits;
}

/**
 * "Buffer: N of M channels used": N counts the workspace's Buffer channels, M is the plan limit.
 * Null when there is no Buffer credential, or when the limit cannot be read and none is cached
 * (the page then leaves the count out instead of failing). Needs a DB scope.
 */
export async function getBufferUsage(
	deps: CredentialDeps,
	workspaceId: string,
): Promise<BufferUsage | null> {
	let limits: { channels: number } | null;
	try {
		limits = await readPlanLimits(deps, workspaceId);
	} catch {
		limits = (await getActiveBufferCredential(workspaceId))?.planLimits ?? null;
	}
	if (!limits) return null;
	return {
		used: await countBufferChannels(workspaceId),
		limit: limits.channels,
	};
}
