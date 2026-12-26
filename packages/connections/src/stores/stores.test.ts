import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { SecretDecryptionError } from "../crypto/encrypt-secret";
import { createKeyRing } from "../crypto/key-ring";
import { createChannel, getChannel, listChannels } from "./channel-store";
import { getCredential, upsertCredential } from "./credential-store";
import {
	ChannelNotFoundError,
	ChannelProfileNotFoundError,
	CredentialNotFoundError,
	DuplicateChannelError,
	InvalidChannelCredentialError,
} from "./errors";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});

afterAll(() => users.cleanup());

const schema = z.object({ accessToken: z.string(), refreshToken: z.string() });
const secret = {
	accessToken: "access-tok-AAA",
	refreshToken: "refresh-tok-BBB",
};

function newCredential(externalAccountId: string, value = secret) {
	return {
		externalAccountId,
		secret: value,
		accessExpiresAt: null,
		refreshExpiresAt: null,
		scopes: ["a", "b"],
	};
}

async function setup() {
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const { alice, bob } = await users.pair();
	return users.inRequest(async () => {
		const profileOf = async (workspaceId: string) => {
			const r = await getDb().query(
				"SELECT id FROM profile WHERE workspace_id = $1",
				[workspaceId],
			);
			return z.string().parse(r.rows[0]?.id);
		};
		return {
			keyRing,
			alice,
			bob,
			aliceProfile: await profileOf(alice.workspaceId),
			bobProfile: await profileOf(bob.workspaceId),
		};
	});
}

function channelInput(
	profileId: string,
	credentialId: string,
	overrides: Record<string, unknown> = {},
) {
	return {
		profileId,
		platform: "x" as const,
		externalAccountId: "x-1",
		handle: "@one",
		displayName: "One",
		publishVia: "api" as const,
		credentialId,
		vendorChannelId: "x-1",
		...overrides,
	};
}

describe("credential store", () => {
	it("stores only an encrypted secret and decrypts it back", async () => {
		const { keyRing, alice } = await setup();
		await users.inRequest(async () => {
			const stored = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			const raw = await getDb().query(
				"SELECT encode(secret, 'escape') AS text, secret_key_id FROM provider_credential WHERE id = $1",
				[stored.id],
			);
			expect(raw.rows[0]?.text).not.toContain("access-tok-AAA");
			expect(raw.rows[0]?.text).not.toContain("refresh-tok-BBB");
			expect(raw.rows[0]?.secret_key_id).toBe(keyRing.currentKeyId);
			const cred = await getCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				credentialId: stored.id,
				secretSchema: schema,
			});
			expect(cred.secret).toEqual(secret);
			expect(cred.scopes).toEqual(["a", "b"]);
		});
	});

	it("keeps the row id and bumps version on a second upsert of the same account", async () => {
		const { keyRing, alice } = await setup();
		await users.inRequest(async () => {
			const base = {
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x" as const,
			};
			const first = await upsertCredential({
				...base,
				credential: newCredential("x-1"),
			});
			await getDb().query(
				"UPDATE provider_credential SET status = 'reconnect_needed' WHERE id = $1",
				[first.id],
			);
			const next = { accessToken: "new-access", refreshToken: "new-refresh" };
			const second = await upsertCredential({
				...base,
				credential: newCredential("x-1", next),
			});
			expect(second.id).toBe(first.id);
			expect(second.version).toBe(first.version + 1);
			const cred = await getCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				credentialId: first.id,
				secretSchema: schema,
			});
			expect(cred.secret).toEqual(next);
			const row = await getDb().query(
				"SELECT status FROM provider_credential WHERE id = $1",
				[first.id],
			);
			expect(row.rows[0]?.status).toBe("active");
		});
	});

	it("gives one row, version 2 and a readable secret for two concurrent upserts", async () => {
		const { keyRing, alice } = await setup();
		await users.inRequest(async () => {
			const upsert = (value: typeof secret) =>
				upsertCredential({
					keyRing,
					workspaceId: alice.workspaceId,
					provider: "x",
					credential: newCredential("x-1", value),
				});
			const [one, two] = await Promise.all([
				upsert({ accessToken: "access-1", refreshToken: "refresh-1" }),
				upsert({ accessToken: "access-2", refreshToken: "refresh-2" }),
			]);
			expect(two.id).toBe(one.id);
			const rows = await getDb().query(
				"SELECT version FROM provider_credential WHERE workspace_id = $1 AND provider = 'x' AND external_account_id = 'x-1'",
				[alice.workspaceId],
			);
			expect(rows.rows).toEqual([{ version: 2 }]);
			const cred = await getCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				credentialId: one.id,
				secretSchema: schema,
			});
			expect(["access-1", "access-2"]).toContain(cred.secret.accessToken);
		});
	});

	it("refuses a secret copied to another credential row or to another workspace", async () => {
		const { keyRing, alice, bob } = await setup();
		await users.inRequest(async () => {
			const source = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			const sameWorkspace = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-2"),
			});
			const otherWorkspace = await upsertCredential({
				keyRing,
				workspaceId: bob.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			for (const target of [sameWorkspace, otherWorkspace]) {
				await getDb().query(
					`UPDATE provider_credential t SET secret = s.secret, secret_key_id = s.secret_key_id
					FROM provider_credential s WHERE s.id = $1 AND t.id = $2`,
					[source.id, target.id],
				);
			}
			await expect(
				getCredential({
					keyRing,
					workspaceId: alice.workspaceId,
					credentialId: sameWorkspace.id,
					secretSchema: schema,
				}),
			).rejects.toBeInstanceOf(SecretDecryptionError);
			await expect(
				getCredential({
					keyRing,
					workspaceId: bob.workspaceId,
					credentialId: otherWorkspace.id,
					secretSchema: schema,
				}),
			).rejects.toBeInstanceOf(SecretDecryptionError);
		});
	});

	it("does not read a credential through another workspace id", async () => {
		const { keyRing, alice, bob } = await setup();
		await users.inRequest(async () => {
			const stored = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			await expect(
				getCredential({
					keyRing,
					workspaceId: bob.workspaceId,
					credentialId: stored.id,
					secretSchema: schema,
				}),
			).rejects.toBeInstanceOf(CredentialNotFoundError);
		});
	});
});

describe("channel store", () => {
	it("creates a channel and returns its ChannelRef with the credential status", async () => {
		const { keyRing, alice, aliceProfile } = await setup();
		await users.inRequest(async () => {
			const cred = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			const ref = await createChannel(
				alice.workspaceId,
				channelInput(aliceProfile, cred.id),
			);
			expect(ref).toEqual({
				id: expect.any(String),
				workspaceId: alice.workspaceId,
				profileId: aliceProfile,
				platform: "x",
				handle: "@one",
				displayName: "One",
				publishVia: "api",
				vendorChannelId: "x-1",
				provider: "x",
				status: "active",
			});
			expect(await getChannel(alice.workspaceId, ref.id)).toEqual(ref);
			expect(await listChannels(alice.workspaceId)).toEqual([ref]);
			expect(
				await listChannels(alice.workspaceId, { profileId: aliceProfile }),
			).toEqual([ref]);
			await getDb().query(
				"UPDATE provider_credential SET status = 'reconnect_needed' WHERE id = $1",
				[cred.id],
			);
			expect((await getChannel(alice.workspaceId, ref.id)).status).toBe(
				"reconnect_needed",
			);
		});
	});

	it("lists only the channels of the given profile", async () => {
		const { keyRing, alice, aliceProfile } = await setup();
		await users.inRequest(async () => {
			const other = await getDb().query<{ id: string }>(
				"INSERT INTO profile (workspace_id, name, color) VALUES ($1, 'Second', '#000000') RETURNING id",
				[alice.workspaceId],
			);
			const otherProfile = z.string().parse(other.rows[0]?.id);
			const one = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			const two = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-2"),
			});
			const inFirst = await createChannel(
				alice.workspaceId,
				channelInput(aliceProfile, one.id),
			);
			const inSecond = await createChannel(
				alice.workspaceId,
				channelInput(otherProfile, two.id, {
					externalAccountId: "x-2",
					vendorChannelId: "x-2",
				}),
			);
			expect(
				await listChannels(alice.workspaceId, { profileId: aliceProfile }),
			).toEqual([inFirst]);
			expect(
				await listChannels(alice.workspaceId, { profileId: otherProfile }),
			).toEqual([inSecond]);
		});
	});

	it("maps an invalid uuid to the typed errors", async () => {
		const { keyRing, alice, aliceProfile } = await setup();
		await users.inRequest(async () => {
			const cred = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			await expect(
				createChannel(alice.workspaceId, channelInput("not-a-uuid", cred.id)),
			).rejects.toBeInstanceOf(ChannelProfileNotFoundError);
			await expect(
				createChannel(
					alice.workspaceId,
					channelInput(aliceProfile, "not-a-uuid"),
				),
			).rejects.toBeInstanceOf(InvalidChannelCredentialError);
		});
	});

	it("returns nothing for another workspace id", async () => {
		const { keyRing, alice, bob, aliceProfile, bobProfile } = await setup();
		await users.inRequest(async () => {
			const cred = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			const ref = await createChannel(
				alice.workspaceId,
				channelInput(aliceProfile, cred.id),
			);
			await expect(getChannel(bob.workspaceId, ref.id)).rejects.toBeInstanceOf(
				ChannelNotFoundError,
			);
			expect(await listChannels(bob.workspaceId)).toEqual([]);
			expect(
				await listChannels(bob.workspaceId, { profileId: aliceProfile }),
			).toEqual([]);
			expect(
				await listChannels(alice.workspaceId, { profileId: bobProfile }),
			).toEqual([]);
		});
	});

	it("refuses a profile of another workspace", async () => {
		const { keyRing, alice, bobProfile } = await setup();
		await users.inRequest(async () => {
			const cred = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			await expect(
				createChannel(alice.workspaceId, channelInput(bobProfile, cred.id)),
			).rejects.toBeInstanceOf(ChannelProfileNotFoundError);
		});
	});

	it("refuses a credential of another workspace, the wrong provider and the wrong method", async () => {
		const { keyRing, alice, bob, aliceProfile } = await setup();
		await users.inRequest(async () => {
			const own = (provider: "x" | "buffer", id: string) =>
				upsertCredential({
					keyRing,
					workspaceId: alice.workspaceId,
					provider,
					credential: newCredential(id),
				});
			const bobCred = await upsertCredential({
				keyRing,
				workspaceId: bob.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			const xCred = await own("x", "x-1");
			const bufferCred = await own("buffer", "buf-1");
			const refused = (
				credentialId: string,
				overrides: Record<string, unknown>,
			) =>
				createChannel(
					alice.workspaceId,
					channelInput(aliceProfile, credentialId, overrides),
				);

			await expect(refused(bobCred.id, {})).rejects.toBeInstanceOf(
				InvalidChannelCredentialError,
			);
			await expect(
				refused(xCred.id, { platform: "bluesky" }),
			).rejects.toBeInstanceOf(InvalidChannelCredentialError);
			await expect(
				refused(xCred.id, { publishVia: "buffer" }),
			).rejects.toBeInstanceOf(InvalidChannelCredentialError);
			await expect(
				refused(bufferCred.id, { publishVia: "api" }),
			).rejects.toBeInstanceOf(InvalidChannelCredentialError);
			await expect(refused(crypto.randomUUID(), {})).rejects.toBeInstanceOf(
				InvalidChannelCredentialError,
			);
			const viaBuffer = await refused(bufferCred.id, { publishVia: "buffer" });
			expect(viaBuffer.provider).toBe("buffer");
			expect(viaBuffer.publishVia).toBe("buffer");
		});
	});

	it("refuses a second channel for the same account and allows another account of the platform", async () => {
		const { keyRing, alice, aliceProfile } = await setup();
		await users.inRequest(async () => {
			const one = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			const two = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-2"),
			});
			await createChannel(
				alice.workspaceId,
				channelInput(aliceProfile, one.id),
			);
			await expect(
				createChannel(alice.workspaceId, channelInput(aliceProfile, one.id)),
			).rejects.toBeInstanceOf(DuplicateChannelError);
			await createChannel(
				alice.workspaceId,
				channelInput(aliceProfile, two.id, {
					externalAccountId: "x-2",
					vendorChannelId: "x-2",
				}),
			);
			expect(await listChannels(alice.workspaceId)).toHaveLength(2);
		});
	});

	it("refuses to move a channel's credential to another workspace's credential", async () => {
		const { keyRing, alice, bob, aliceProfile } = await setup();
		await users.inRequest(async () => {
			const mine = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			const theirs = await upsertCredential({
				keyRing,
				workspaceId: bob.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			const ref = await createChannel(
				alice.workspaceId,
				channelInput(aliceProfile, mine.id),
			);
			await expect(
				getDb().query("UPDATE channel SET credential_id = $2 WHERE id = $1", [
					ref.id,
					theirs.id,
				]),
			).rejects.toMatchObject({ code: "23514" });
		});
	});
});

describe("channel profile binding", () => {
	it("refuses a channel whose profile belongs to another workspace, on insert and on update", async () => {
		const { keyRing, alice, aliceProfile, bobProfile } = await setup();
		await users.inRequest(async () => {
			const cred = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "x",
				credential: newCredential("x-1"),
			});
			await expect(
				getDb().query(
					`INSERT INTO channel (id, workspace_id, profile_id, platform, external_account_id, handle,
						display_name, publish_via, credential_id, vendor_channel_id)
					VALUES ($1, $2, $3, 'x', 'x-1', '@one', 'One', 'api', $4, 'x-1')`,
					[crypto.randomUUID(), alice.workspaceId, bobProfile, cred.id],
				),
			).rejects.toMatchObject({ code: "23503" });
			const ref = await createChannel(
				alice.workspaceId,
				channelInput(aliceProfile, cred.id),
			);
			await expect(
				getDb().query("UPDATE channel SET profile_id = $2 WHERE id = $1", [
					ref.id,
					bobProfile,
				]),
			).rejects.toMatchObject({ code: "23503" });
		});
	});
});
