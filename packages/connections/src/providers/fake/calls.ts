import { z } from "zod";
import { assertFakeEnabled } from "./enabled";
import type { FakeFaultResult } from "./faults";

export type FakeCallName =
	| "listAccounts"
	| "planLimits"
	| "refresh"
	| "publish"
	| "revoke"
	| "metrics"
	| "describe";

/** One call the Fake vendor received. It never holds a token. */
export type FakeCall = {
	credentialId: string;
	call: FakeCallName;
	outcome: FakeFaultResult | "expired_token" | "used_refresh_token";
	at: string;
	externalPostId?: string;
};

type CallEnv = Pick<Env, "DEV_ROUTES" | "HEARTBEAT_KV">;

let sequence = 0;
const TTL_SECONDS = 3600;
const PAGE_LIMIT = 1000;
const Stored = z.object({
	credentialId: z.string(),
	call: z.enum([
		"listAccounts",
		"planLimits",
		"refresh",
		"publish",
		"revoke",
		"metrics",
		"describe",
	]),
	outcome: z.string(),
	at: z.string(),
	externalPostId: z.string().optional(),
});

/** One KV key per call under a credential prefix, so two calls at once never overwrite each other. */
export async function recordFakeCall(
	env: CallEnv,
	call: FakeCall,
): Promise<void> {
	assertFakeEnabled(env);
	sequence += 1;
	const key = `fake:calls:${call.credentialId}:${call.at}:${String(sequence).padStart(12, "0")}:${crypto.randomUUID()}`;
	await env.HEARTBEAT_KV.put(key, "1", {
		expirationTtl: TTL_SECONDS,
		metadata: call,
	});
}

/** Calls oldest first, for one credential or all. */
export async function listFakeCalls(
	env: CallEnv,
	credentialId?: string,
): Promise<FakeCall[]> {
	assertFakeEnabled(env);
	const prefix = credentialId ? `fake:calls:${credentialId}:` : "fake:calls:";
	const listed = await env.HEARTBEAT_KV.list({ prefix, limit: PAGE_LIMIT });
	const calls: FakeCall[] = [];
	for (const key of listed.keys) {
		const parsed = Stored.safeParse(key.metadata);
		if (parsed.success) calls.push(parsed.data as FakeCall);
	}
	return calls.sort((a, b) => a.at.localeCompare(b.at));
}
