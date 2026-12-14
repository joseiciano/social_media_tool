import { z } from "zod";
import { assertFakeEnabled } from "./enabled";

export const FAKE_FAULT_CALLS = [
	"refresh",
	"publish",
	"revoke",
	"metrics",
	"describe",
] as const;
export type FakeFaultCall = (typeof FAKE_FAULT_CALLS)[number];

export const FAKE_FAULT_RESULTS = [
	"ok",
	"retryable",
	"permanent",
	"reconnect",
	"unknown_outcome",
] as const;
export type FakeFaultResult = (typeof FAKE_FAULT_RESULTS)[number];

export const FAKE_POST_OPTION_SETS = [
	"default",
	"kitchen-sink",
	"tiktok",
	"tiktok-blocked",
] as const;
export type FakePostOptionSet = (typeof FAKE_POST_OPTION_SETS)[number];

const CredentialId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const FaultResult = z.enum(FAKE_FAULT_RESULTS);

/** The body of `POST /__dev/fake-platform/faults`. */
export const FaultsInput = z
	.strictObject({
		refresh: FaultResult,
		publish: FaultResult,
		revoke: FaultResult,
		metrics: FaultResult,
		describe: FaultResult,
		postOptions: z.enum(FAKE_POST_OPTION_SETS),
		expireAccess: CredentialId,
		bufferPlanLimit: z.number().int().min(0).max(100),
	})
	.partial()
	.refine((value) => Object.keys(value).length > 0, "empty");
export type FaultsInput = z.infer<typeof FaultsInput>;

type FaultEnv = Pick<Env, "DEV_ROUTES" | "HEARTBEAT_KV">;

const TTL_SECONDS = 3600;
const faultKey = (call: FakeFaultCall) => `fake:fault:${call}`;
const POST_OPTIONS_KEY = "fake:post-options";
const PLAN_LIMIT_KEY = "fake:buffer-plan-limit";
export const DEFAULT_FAKE_BUFFER_PLAN_LIMIT = 3;
const expiredKey = (credentialId: string) => `fake:expired:${credentialId}`;

/** Sets the next result of each call type, and expires an access token at once. `ok` clears the switch. */
export async function setFakeFaults(
	env: FaultEnv,
	input: FaultsInput,
): Promise<void> {
	assertFakeEnabled(env);
	for (const call of FAKE_FAULT_CALLS) {
		const result = input[call];
		if (result === undefined) continue;
		if (result === "ok") await env.HEARTBEAT_KV.delete(faultKey(call));
		else {
			await env.HEARTBEAT_KV.put(faultKey(call), result, {
				expirationTtl: TTL_SECONDS,
			});
		}
	}
	if (input.postOptions !== undefined) {
		if (input.postOptions === "default") {
			await env.HEARTBEAT_KV.delete(POST_OPTIONS_KEY);
		} else {
			await env.HEARTBEAT_KV.put(POST_OPTIONS_KEY, input.postOptions, {
				expirationTtl: TTL_SECONDS,
			});
		}
	}
	if (input.bufferPlanLimit !== undefined) {
		await env.HEARTBEAT_KV.put(PLAN_LIMIT_KEY, String(input.bufferPlanLimit), {
			expirationTtl: TTL_SECONDS,
		});
	}
	if (input.expireAccess !== undefined) {
		await env.HEARTBEAT_KV.put(expiredKey(input.expireAccess), "1", {
			expirationTtl: TTL_SECONDS,
		});
	}
}

/** Reads and clears the switch for a call type: it applies to the next call only. */
export async function takeFakeFault(
	env: FaultEnv,
	call: FakeFaultCall,
): Promise<FakeFaultResult> {
	const stored = await env.HEARTBEAT_KV.get(faultKey(call));
	if (stored === null) return "ok";
	await env.HEARTBEAT_KV.delete(faultKey(call));
	const parsed = FaultResult.safeParse(stored);
	return parsed.success ? parsed.data : "ok";
}

export async function isFakeAccessExpired(
	env: FaultEnv,
	credentialId: string,
): Promise<boolean> {
	return (await env.HEARTBEAT_KV.get(expiredKey(credentialId))) !== null;
}

export async function clearFakeAccessExpiry(
	env: FaultEnv,
	credentialId: string,
): Promise<void> {
	await env.HEARTBEAT_KV.delete(expiredKey(credentialId));
}

/** The channel limit the fake Buffer plan reports. The faults route sets it; the default is 3. */
export async function getFakeBufferPlanLimit(env: FaultEnv): Promise<number> {
	const stored = await env.HEARTBEAT_KV.get(PLAN_LIMIT_KEY);
	const parsed = z.coerce.number().int().min(0).safeParse(stored);
	return stored !== null && parsed.success
		? parsed.data
		: DEFAULT_FAKE_BUFFER_PLAN_LIMIT;
}

/** The option set the Fake's `describePostOptions` returns. The faults route sets it; the default is `default`. */
export async function getFakePostOptionSet(
	env: FaultEnv,
): Promise<FakePostOptionSet> {
	const stored = await env.HEARTBEAT_KV.get(POST_OPTIONS_KEY);
	const parsed = z.enum(FAKE_POST_OPTION_SETS).safeParse(stored);
	return parsed.success ? parsed.data : "default";
}
