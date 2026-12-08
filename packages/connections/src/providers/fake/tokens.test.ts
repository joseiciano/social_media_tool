import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { useFakeRefreshToken } from "./tokens";

describe("useFakeRefreshToken", () => {
	it("does not burn a token when the KV write fails", async () => {
		const token = `fake-rt-${crypto.randomUUID()}`;
		const failing = {
			HEARTBEAT_KV: {
				get: async () => null,
				put: async () => {
					throw new Error("kv down");
				},
			},
		} as unknown as Pick<Env, "HEARTBEAT_KV">;
		await expect(useFakeRefreshToken(failing, token)).rejects.toThrow(
			"kv down",
		);
		expect(await useFakeRefreshToken(env, token)).toBe(true);
		expect(await useFakeRefreshToken(env, token)).toBe(false);
	});
});
