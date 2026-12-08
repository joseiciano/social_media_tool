import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { assertProfileInWorkspace } from "./profile-ownership";
import {
	createProfile,
	DuplicateProfileNameError,
	InvalidProfileNameError,
	listProfiles,
	PROFILE_COLORS,
	ProfileNotFoundError,
} from "./profiles";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});

afterAll(() => users.cleanup());

describe("profiles", () => {
	it("a new workspace lists its first profile with color emerald and 0 accounts", async () => {
		const alice = await users.create("alice");
		const profiles = await users.inRequest(() =>
			listProfiles(alice.workspaceId),
		);
		expect(profiles).toEqual([
			{
				id: expect.any(String),
				name: "My content",
				color: "emerald",
				accountCount: 0,
			},
		]);
	});

	it("assigns colors by creation index mod 5 and lists in creation order", async () => {
		const alice = await users.create("alice");
		const names = ["A", "B", "C", "D", "E", "F", "G"];
		const profiles = await users.inRequest(async () => {
			for (const name of names)
				await createProfile(alice.workspaceId, { name });
			return listProfiles(alice.workspaceId);
		});
		expect(profiles.map((p) => p.name)).toEqual(["My content", ...names]);
		expect(profiles.map((p) => p.color)).toEqual(
			[...PROFILE_COLORS, ...PROFILE_COLORS].slice(0, 8),
		);
		expect(profiles[5]?.color).toBe("emerald");
	});

	it("rejects a duplicate name ignoring case, also with spaces around it", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			await expect(
				createProfile(alice.workspaceId, { name: "my CONTENT" }),
			).rejects.toBeInstanceOf(DuplicateProfileNameError);
			await expect(
				createProfile(alice.workspaceId, { name: "  my content " }),
			).rejects.toBeInstanceOf(DuplicateProfileNameError);
			expect(await listProfiles(alice.workspaceId)).toHaveLength(1);
		});
	});

	it("allows the same name in another workspace", async () => {
		const { alice, bob } = await users.pair();
		const created = await users.inRequest(async () => {
			await createProfile(alice.workspaceId, { name: "Shared" });
			return createProfile(bob.workspaceId, { name: "Shared" });
		});
		expect(created.name).toBe("Shared");
	});

	it("accepts 40 characters and rejects 41, empty and blank names", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const ok = await createProfile(alice.workspaceId, {
				name: "x".repeat(40),
			});
			expect(ok.name).toHaveLength(40);
			for (const name of ["x".repeat(41), "", "   "]) {
				await expect(
					createProfile(alice.workspaceId, { name }),
				).rejects.toBeInstanceOf(InvalidProfileNameError);
			}
			await expect(
				createProfile(alice.workspaceId, { name: 5 as unknown as string }),
			).rejects.toBeInstanceOf(InvalidProfileNameError);
		});
	});

	it("concurrent creates in one workspace get distinct colors in sequence", async () => {
		const alice = await users.create("alice");
		const created = await users.inRequest(() =>
			Promise.all(
				["P1", "P2", "P3", "P4"].map((name) =>
					createProfile(alice.workspaceId, { name }),
				),
			),
		);
		const colors = created.map((p) => p.color).sort();
		expect(colors).toEqual(["amber", "rose", "sky", "violet"]);
	});

	it("counts the channel rows of each profile", async () => {
		const { alice, bob } = await users.pair();
		await users.inRequest(async () => {
			const second = await createProfile(alice.workspaceId, { name: "Second" });
			const [first] = await listProfiles(alice.workspaceId);
			expect(first?.accountCount).toBe(0);
			const addChannel = async (profileId: string, accountId: string) => {
				const credentialId = crypto.randomUUID();
				await getDb().query(
					`INSERT INTO provider_credential (id, workspace_id, provider, external_account_id, secret, secret_key_id)
					VALUES ($1, $2, 'x', $3, '\\x00', 'k')`,
					[credentialId, alice.workspaceId, accountId],
				);
				await getDb().query(
					`INSERT INTO channel (id, workspace_id, profile_id, platform, external_account_id, handle, display_name, publish_via, credential_id, vendor_channel_id)
					VALUES ($1, $2, $3, 'x', $4, 'h', 'd', 'api', $5, $4)`,
					[
						crypto.randomUUID(),
						alice.workspaceId,
						profileId,
						accountId,
						credentialId,
					],
				);
			};
			if (!first) throw new Error("no first profile");
			await addChannel(first.id, "a1");
			await addChannel(first.id, "a2");
			await addChannel(second.id, "a3");
			const counts = (await listProfiles(alice.workspaceId)).map(
				(p) => p.accountCount,
			);
			expect(counts).toEqual([2, 1]);
			expect(
				(await listProfiles(bob.workspaceId)).map((p) => p.accountCount),
			).toEqual([0]);
		});
	});

	it("never lists another workspace's profiles", async () => {
		const { alice, bob } = await users.pair();
		await users.inRequest(() =>
			createProfile(bob.workspaceId, { name: "Bob only" }),
		);
		const profiles = await users.inRequest(() =>
			listProfiles(alice.workspaceId),
		);
		expect(profiles.map((p) => p.name)).toEqual(["My content"]);
	});
});

describe("assertProfileInWorkspace", () => {
	it("accepts an own profile and rejects another workspace's, an unknown id and a non-id", async () => {
		const { alice, bob } = await users.pair();
		await users.inRequest(async () => {
			const own = (await listProfiles(alice.workspaceId))[0];
			const foreign = (await listProfiles(bob.workspaceId))[0];
			if (!own || !foreign) throw new Error("missing profile");
			await expect(
				assertProfileInWorkspace(alice.workspaceId, own.id),
			).resolves.toBeUndefined();
			for (const id of [
				foreign.id,
				crypto.randomUUID(),
				"not-a-uuid",
				"all",
				"",
			]) {
				await expect(
					assertProfileInWorkspace(alice.workspaceId, id),
				).rejects.toBeInstanceOf(ProfileNotFoundError);
			}
		});
	});
});
