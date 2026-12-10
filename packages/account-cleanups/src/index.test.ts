import { env } from "cloudflare:workers";
import {
	createChannel,
	createKeyRing,
	upsertCredential,
} from "@app/connections";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import {
	createProfile,
	listAccountCleanups,
	summarizeAccountDeletion,
} from "@app/workspace";
import { afterAll, describe, expect, it } from "vitest";
import "./index";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});

afterAll(() => users.cleanup());

describe("account-cleanups", () => {
	it("registers the profiles summary line, singular for one and plural for more", async () => {
		const alice = await users.create("alice");
		const lines = await users.inRequest(async () => {
			const one = await summarizeAccountDeletion(alice.workspaceId);
			await createProfile(alice.workspaceId, { name: "Second" });
			await createProfile(alice.workspaceId, { name: "Third" });
			const three = await summarizeAccountDeletion(alice.workspaceId);
			return { one, three };
		});
		expect(lines.one).toContain("1 profile is deleted.");
		expect(lines.three).toContain("3 profiles are deleted.");
	});

	it("shows no profiles line when the workspace has no profiles", async () => {
		const alice = await users.create("alice");
		const lines = await users.inRequest(async () => {
			await getDb().query("DELETE FROM profile WHERE workspace_id = $1", [
				alice.workspaceId,
			]);
			return summarizeAccountDeletion(alice.workspaceId);
		});
		expect(lines.filter((line) => line.includes("profile"))).toEqual([]);
	});

	it("registers the connections entry in the revoke phase", () => {
		expect(
			listAccountCleanups().find((entry) => entry.name === "connections")
				?.phase,
		).toBe("revoke");
	});

	it("adds the connected accounts line to the confirmation, counting channels", async () => {
		const alice = await users.create("alice");
		const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
		const lines = await users.inRequest(async () => {
			const profile = await getDb().query<{ id: string }>(
				"SELECT id FROM profile WHERE workspace_id = $1",
				[alice.workspaceId],
			);
			const credential = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "fake",
				credential: {
					externalAccountId: "ada",
					secret: {
						accessToken: "fake-at-1",
						refreshToken: "fake-rt-1",
						handle: "ada",
						accountCount: 2,
					},
					accessExpiresAt: new Date(Date.now() + 3_600_000),
					refreshExpiresAt: null,
					scopes: ["fake.read"],
				},
			});
			for (const id of ["ada", "ada-2"]) {
				await createChannel(alice.workspaceId, {
					profileId: String(profile.rows[0]?.id),
					platform: "fake",
					externalAccountId: id,
					handle: `@${id}`,
					displayName: id,
					publishVia: "api",
					credentialId: credential.id,
					vendorChannelId: id,
				});
			}
			return summarizeAccountDeletion(alice.workspaceId);
		});
		expect(lines).toContain(
			"2 connected accounts are disconnected, and our access to each one is removed.",
		);
	});
});
