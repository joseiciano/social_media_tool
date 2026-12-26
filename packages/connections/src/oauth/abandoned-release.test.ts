import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { z } from "zod";
import { createKeyRing } from "../crypto/key-ring";
import { makeFakeAuthorizationCode } from "../providers/fake/authorization";
import { ABANDONED_RELEASE_DELAY_MS } from "./abandoned-release";
import { completeCallback } from "./complete-callback";
import { startAuthorization } from "./start-authorization";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());
const on: Env = { ...env, DEV_ROUTES: "1" };

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());

describe("release of an abandoned credential", () => {
	it("starts credential-release 1 hour after an OAuth intent, which covers an unused account choice", async () => {
		const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
		const { alice } = await users.pair();
		await users.inRequest(async () => {
			const profile = await getDb().query(
				"SELECT id FROM profile WHERE workspace_id = $1",
				[alice.workspaceId],
			);
			const profileId = z.string().parse(profile.rows[0]?.id);
			const started = await startAuthorization({
				env: on,
				keyRing,
				session: alice,
				provider: "fake",
				query: new URLSearchParams({
					intent: "connect",
					profile: profileId,
					platform: "fake",
				}),
				requestId: "req-a",
			});
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const state = new URL(started.location).searchParams.get("state") ?? "";
			const before = Date.now();
			const result = await completeCallback({
				env: on,
				keyRing,
				session: alice,
				provider: "fake",
				params: new URLSearchParams({
					code: makeFakeAuthorizationCode({ handle: "many", accounts: 3 }),
					state,
				}),
				requestId: "req-a",
			});
			expect(result.outcome.code).toBe("choose_accounts");
			const line = logs.find((l) => l.includes('"job_started"'));
			const fields = JSON.parse(line ?? "{}");
			expect(fields.type).toBe("credential-release");
			const runAt = Date.parse(fields.runAt);
			expect(runAt).toBeGreaterThanOrEqual(before + ABANDONED_RELEASE_DELAY_MS);
			expect(runAt).toBeLessThanOrEqual(
				Date.now() + ABANDONED_RELEASE_DELAY_MS,
			);
			expect(line).not.toContain("fake-rt-");
		});
	});
	it("starts credential-release 1 hour after the connect_buffer intent too", async () => {
		const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
		const { alice } = await users.pair();
		await users.inRequest(async () => {
			const profile = await getDb().query(
				"SELECT id FROM profile WHERE workspace_id = $1",
				[alice.workspaceId],
			);
			const profileId = z.string().parse(profile.rows[0]?.id);
			const started = await startAuthorization({
				env: on,
				keyRing,
				session: alice,
				provider: "buffer",
				query: new URLSearchParams({
					intent: "connect_buffer",
					profile: profileId,
					platform: "fake",
				}),
				requestId: "req-b",
			});
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const state = new URL(started.location).searchParams.get("state") ?? "";
			const before = Date.now();
			const result = await completeCallback({
				env: on,
				keyRing,
				session: alice,
				provider: "buffer",
				params: new URLSearchParams({
					code: makeFakeAuthorizationCode({ handle: "buf", accounts: 2 }),
					state,
				}),
				requestId: "req-b",
			});
			expect(result.outcome.code).toBe("choose_accounts");
			const line = logs.find((l) => l.includes('"job_started"'));
			const fields = JSON.parse(line ?? "{}");
			expect(fields.type).toBe("credential-release");
			expect(Date.parse(fields.runAt)).toBeGreaterThanOrEqual(
				before + ABANDONED_RELEASE_DELAY_MS,
			);
		});
	});
});
