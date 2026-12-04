import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { createProfile, summarizeAccountDeletion } from "@app/workspace";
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
});
