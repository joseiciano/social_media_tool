import { z } from "zod";

export const FakeSecret = z.object({
	accessToken: z.string().min(1),
	refreshToken: z.string().min(1),
	handle: z.string().min(1),
	accountCount: z.number().int().min(1).max(3),
	/** Set when the refresh token ends: each refresh moves the end this many days from now. */
	refreshLifetimeDays: z.number().int().min(1).max(365).optional(),
});
export type FakeSecret = z.infer<typeof FakeSecret>;

export const ACCESS_TOKEN_SECONDS = 3600;
const REFRESH_PREFIX = "fake-rt-";
const ACCESS_PREFIX = "fake-at-";

/** Refresh tokens this isolate has seen used. */
const usedInProcess = new Set<string>();
const inFlight = new Set<string>();

type UsedEnv = Pick<Env, "HEARTBEAT_KV">;

async function usedKey(refreshToken: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(refreshToken),
	);
	const hex = [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
	return `fake:used:${hex}`;
}

export function issueFakeTokens(): {
	accessToken: string;
	refreshToken: string;
} {
	return {
		accessToken: `${ACCESS_PREFIX}${crypto.randomUUID()}`,
		refreshToken: `${REFRESH_PREFIX}${crypto.randomUUID()}`,
	};
}

/**
 * Uses a refresh token once. Returns false when it was used before, here or in the other
 * Worker (KV keeps a hash of it, never the token). A token that this server never saw but that
 * has the right shape counts as unused, so a dev restart does not break stored connections.
 */
export async function useFakeRefreshToken(
	env: UsedEnv,
	refreshToken: string,
): Promise<boolean> {
	if (!refreshToken.startsWith(REFRESH_PREFIX)) return false;
	if (usedInProcess.has(refreshToken) || inFlight.has(refreshToken))
		return false;
	inFlight.add(refreshToken);
	try {
		const key = await usedKey(refreshToken);
		if ((await env.HEARTBEAT_KV.get(key)) !== null) {
			usedInProcess.add(refreshToken);
			return false;
		}
		await env.HEARTBEAT_KV.put(key, "1", { expirationTtl: 30 * 24 * 3600 });
		usedInProcess.add(refreshToken);
		return true;
	} finally {
		inFlight.delete(refreshToken);
	}
}
