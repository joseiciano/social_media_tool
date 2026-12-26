import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { createKeyRing } from "../crypto/key-ring";
import {
	consumeAttempt,
	createAttempt,
	deleteExpiredAttempts,
	hashState,
	newState,
} from "./attempt-store";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

describe("oauth attempt store", () => {
	it("encrypts pending, consumes once and refuses a second consume", async () => {
		const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
		const user = await users.create("attempt");
		await users.inRequest(async () => {
			const state = newState();
			await createAttempt({
				keyRing,
				state,
				workspaceId: user.workspaceId,
				userId: user.userId,
				provider: "fake",
				intent: "connect",
				profileId: null,
				platform: "fake",
				channelId: null,
				pending: { verifier: "verifier-SECRET-123" },
			});
			const raw = await getDb().query<{ pending: Uint8Array }>(
				"SELECT pending FROM oauth_attempt WHERE state_hash = $1",
				[await hashState(state)],
			);
			const bytes = new Uint8Array(raw.rows[0]?.pending ?? []);
			expect(new TextDecoder().decode(bytes)).not.toContain("verifier-SECRET");
			const first = await consumeAttempt({ keyRing, state });
			expect(first?.pending).toEqual({ verifier: "verifier-SECRET-123" });
			expect(first?.expiresAt.getTime()).toBeGreaterThan(Date.now());
			expect(await consumeAttempt({ keyRing, state })).toBeNull();
		});
	});

	it("deletes only expired attempts of the workspace", async () => {
		const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
		const user = await users.create("attempt");
		await users.inRequest(async () => {
			const old = newState();
			const fresh = newState();
			for (const state of [old, fresh]) {
				await createAttempt({
					keyRing,
					state,
					workspaceId: user.workspaceId,
					userId: user.userId,
					provider: "fake",
					intent: "connect",
					profileId: null,
					platform: null,
					channelId: null,
					pending: null,
				});
			}
			await getDb().query(
				"UPDATE oauth_attempt SET expires_at = now() - interval '1 second' WHERE state_hash = $1",
				[await hashState(old)],
			);
			await deleteExpiredAttempts(user.workspaceId);
			expect(await consumeAttempt({ keyRing, state: old })).toBeNull();
			expect(await consumeAttempt({ keyRing, state: fresh })).not.toBeNull();
		});
	});
});
