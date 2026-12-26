import { env } from "cloudflare:workers";
import { clearChannelStats, registerChannelStats } from "@app/channel-stats";
import {
	completeCallback,
	createChannel,
	createKeyRing,
	makeFakeAuthorizationCode,
	startAuthorization,
	upsertCredential,
} from "@app/connections";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { createProfile } from "@app/workspace";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildChannelsPage } from "./channels-page";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
const on = { ...env, DEV_ROUTES: "1" };

afterAll(() => users.cleanup());
beforeEach(clearChannelStats);
afterEach(clearChannelStats);

async function setup() {
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const { alice, bob } = await users.pair();
	return users.inRequest(async () => {
		const first = await getDb().query<{ id: string }>(
			"SELECT id FROM profile WHERE workspace_id = $1",
			[alice.workspaceId],
		);
		const cooking = await createProfile(alice.workspaceId, { name: "Cooking" });
		const profileOf = async (profileId: string, account: string) => {
			const credential = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "fake",
				credential: {
					externalAccountId: account,
					secret: { accessToken: "a", refreshToken: "r" },
					accessExpiresAt: new Date("2030-01-01T00:00:00Z"),
					refreshExpiresAt: null,
					scopes: [],
				},
			});
			return createChannel(alice.workspaceId, {
				profileId,
				platform: "fake",
				externalAccountId: account,
				handle: `@${account}`,
				displayName: account,
				publishVia: "api",
				credentialId: credential.id,
				vendorChannelId: account,
			});
		};
		const mine = first.rows[0]?.id ?? "";
		const a = await profileOf(mine, "ada");
		const b = await profileOf(cooking.id, "bo");
		return { alice, bob, mine, cooking, a, b };
	});
}

describe("buildChannelsPage", () => {
	it("returns all channels with default stats, expiry and providers, and no Buffer usage yet", async () => {
		const { alice } = await setup();
		const page = await users.inRequest(() =>
			buildChannelsPage({
				env: on,
				workspaceId: alice.workspaceId,
				profile: undefined,
			}),
		);
		expect(page.channels.map((channel) => channel.handle)).toEqual([
			"@ada",
			"@bo",
		]);
		expect(page.channels[0]).toMatchObject({
			queuedPosts: 0,
			lastSync: "Not synced yet",
			accessExpiresAt: "2030-01-01T00:00:00.000Z",
			publishVia: "api",
		});
		expect(page.buffer).toBeNull();
		expect(page.showQueuedPosts).toBe(false);
		expect(page.providers).toEqual([
			expect.objectContaining({
				id: "bluesky",
				configured: true,
				connectInput: {
					label: "Bluesky handle",
					placeholder: "you.bsky.social",
				},
			}),
			expect.objectContaining({ id: "youtube", configured: true }),
			expect.objectContaining({ id: "linkedin", configured: true }),
			expect.objectContaining({ id: "x", configured: true }),
			expect.objectContaining({ id: "tiktok", configured: true }),
			expect.objectContaining({ id: "fake", configured: true }),
			expect.objectContaining({ id: "buffer", configured: true }),
		]);
	});

	it("keeps one profile's channels for its id and shows all for a foreign or unknown id", async () => {
		const { alice, bob, cooking } = await setup();
		const run = (profile: string) =>
			users.inRequest(() =>
				buildChannelsPage({ env: on, workspaceId: alice.workspaceId, profile }),
			);
		expect((await run(cooking.id)).channels.map((c) => c.handle)).toEqual([
			"@bo",
		]);
		const bobProfile = await users.inRequest(async () => {
			const r = await getDb().query<{ id: string }>(
				"SELECT id FROM profile WHERE workspace_id = $1",
				[bob.workspaceId],
			);
			return r.rows[0]?.id ?? "";
		});
		expect((await run(bobProfile)).channels).toHaveLength(2);
		expect((await run("all")).channels).toHaveLength(2);
	});

	it("takes the numbers from the registry", async () => {
		const { alice, a } = await setup();
		registerChannelStats({
			name: "test",
			queuedPosts: async () => new Map([[a.id, 3]]),
			lastSync: async () => new Map([[a.id, "Synced 1 hour ago"]]),
		});
		const page = await users.inRequest(() =>
			buildChannelsPage({
				env: on,
				workspaceId: alice.workspaceId,
				profile: undefined,
			}),
		);
		expect(page.channels[0]).toMatchObject({
			queuedPosts: 3,
			lastSync: "Synced 1 hour ago",
		});
		expect(page.channels[1]).toMatchObject({
			queuedPosts: 0,
			lastSync: "Not synced yet",
		});
		expect(page.showQueuedPosts).toBe(true);
	});

	it("marks a sign-in that ends within 7 days, and only while the account is connected", async () => {
		const { alice, a, b } = await setup();
		const day = 24 * 60 * 60 * 1000;
		const page = await users.inRequest(async () => {
			const set = (channelId: string, endsInMs: number) =>
				getDb().query(
					`UPDATE provider_credential SET refresh_expires_at = $2
					WHERE id = (SELECT credential_id FROM channel WHERE id = $1)`,
					[channelId, new Date(Date.now() + endsInMs)],
				);
			await set(a.id, 3 * day);
			await set(b.id, 30 * day);
			return buildChannelsPage({
				env: on,
				workspaceId: alice.workspaceId,
				profile: undefined,
			});
		});
		const [ada, bo] = page.channels;
		expect(Date.parse(ada?.signInExpiresAt ?? "")).toBeGreaterThan(
			Date.now() + 2 * day,
		);
		expect(Date.parse(ada?.signInExpiresAt ?? "")).toBeLessThan(
			Date.now() + 4 * day,
		);
		expect(bo?.signInExpiresAt).toBeNull();
		const reconnecting = await users.inRequest(async () => {
			await getDb().query(
				`UPDATE provider_credential SET status = 'reconnect_needed', status_reason = 'sign-in expired'
				WHERE id = (SELECT credential_id FROM channel WHERE id = $1)`,
				[a.id],
			);
			return buildChannelsPage({
				env: on,
				workspaceId: alice.workspaceId,
				profile: undefined,
			});
		});
		expect(reconnecting.channels[0]?.signInExpiresAt).toBeNull();
	});

	it("shows the end of a LinkedIn sign-in 6 days ahead, and no warning 30 days ahead", async () => {
		const { alice, mine } = await setup();
		const day = 24 * 60 * 60 * 1000;
		const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
		const page = await users.inRequest(async () => {
			const add = async (sub: string, endsInMs: number) => {
				const credential = await upsertCredential({
					keyRing,
					workspaceId: alice.workspaceId,
					provider: "linkedin",
					credential: {
						externalAccountId: sub,
						secret: { accessToken: "a" },
						accessExpiresAt: new Date(Date.now() + endsInMs),
						refreshExpiresAt: null,
						scopes: ["openid", "profile", "w_member_social"],
					},
				});
				await createChannel(alice.workspaceId, {
					profileId: mine,
					platform: "linkedin",
					externalAccountId: sub,
					handle: sub,
					displayName: sub,
					publishVia: "api",
					credentialId: credential.id,
					vendorChannelId: sub,
				});
			};
			await add("li-soon", 6 * day);
			await add("li-later", 30 * day);
			return buildChannelsPage({
				env: on,
				workspaceId: alice.workspaceId,
				profile: undefined,
			});
		});
		const soon = page.channels.find((channel) => channel.handle === "li-soon");
		const later = page.channels.find(
			(channel) => channel.handle === "li-later",
		);
		expect(Date.parse(soon?.signInExpiresAt ?? "")).toBeGreaterThan(
			Date.now() + 5 * day,
		);
		expect(Date.parse(soon?.signInExpiresAt ?? "")).toBeLessThan(
			Date.now() + 7 * day,
		);
		expect(soon).toMatchObject({ provider: "linkedin", revokes: false });
		expect(later?.signInExpiresAt).toBeNull();
	});

	it("has no sign-in end for a Fake refresh token that never ends", async () => {
		const { alice } = await setup();
		const page = await users.inRequest(() =>
			buildChannelsPage({
				env: on,
				workspaceId: alice.workspaceId,
				profile: undefined,
			}),
		);
		expect(page.channels.map((channel) => channel.signInExpiresAt)).toEqual([
			null,
			null,
		]);
	});

	it("lists no Fake provider when DEV_ROUTES is off", async () => {
		const { alice } = await setup();
		const page = await users.inRequest(() =>
			buildChannelsPage({
				env: { ...env, DEV_ROUTES: undefined } as unknown as typeof on,
				workspaceId: alice.workspaceId,
				profile: undefined,
			}),
		);
		expect(page.providers.map((provider) => provider.id)).toEqual([
			"bluesky",
			"youtube",
			"linkedin",
			"x",
			"tiktok",
			"buffer",
		]);
	});
});

describe("buildChannelsPage account choice", () => {
	async function openChoice() {
		const { alice, bob, cooking } = await setup();
		const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
		const session = { userId: alice.userId, workspaceId: alice.workspaceId };
		const choiceId = await users.inRequest(async () => {
			const started = await startAuthorization({
				env: on,
				keyRing,
				session,
				provider: "fake",
				query: new URLSearchParams({
					intent: "connect",
					profile: cooking.id,
					platform: "fake",
				}),
				requestId: "req",
			});
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const result = await completeCallback({
				env: on,
				keyRing,
				session,
				provider: "fake",
				params: new URLSearchParams({
					code: makeFakeAuthorizationCode({ handle: "limited", accounts: 3 }),
					state: new URL(started.location).searchParams.get("state") ?? "",
				}),
				requestId: "req",
			});
			return result.outcome.choiceId ?? "";
		});
		return { alice, bob, choiceId };
	}

	it("returns picker data for the owner, with the reason text and no token", async () => {
		const { alice, choiceId } = await openChoice();
		const page = await users.inRequest(() =>
			buildChannelsPage({
				env: on,
				workspaceId: alice.workspaceId,
				profile: undefined,
				userId: alice.userId,
				choice: choiceId,
			}),
		);
		expect(page.choice).toEqual({
			id: choiceId,
			profileName: "Cooking",
			platform: "fake",
			viaBuffer: false,
			bufferRemaining: null,
			candidates: [
				{
					vendorChannelId: "fake-channel-limited",
					platform: "fake",
					handle: "@limited",
					displayName: "Fake limited",
					disabledReason: null,
				},
				{
					vendorChannelId: "fake-channel-limited-2",
					platform: "fake",
					handle: "@limited-2",
					displayName: "Fake limited-2",
					disabledReason: null,
				},
				{
					vendorChannelId: "fake-channel-limited-3",
					platform: "fake",
					handle: "@limited-3",
					displayName: "Fake limited-3",
					disabledReason: "Needs a business account",
				},
			],
		});
		expect(JSON.stringify(page.choice)).not.toMatch(/fake-at-|fake-rt-/);
	});

	it("returns no choice for another user, another workspace or an unknown id", async () => {
		const { alice, bob, choiceId } = await openChoice();
		const run = (workspaceId: string, userId: string, choice: string) =>
			users.inRequest(() =>
				buildChannelsPage({
					env: on,
					workspaceId,
					profile: undefined,
					userId,
					choice,
				}),
			);
		expect(
			(await run(alice.workspaceId, bob.userId, choiceId)).choice,
		).toBeNull();
		expect(
			(await run(bob.workspaceId, bob.userId, choiceId)).choice,
		).toBeNull();
		expect(
			(await run(alice.workspaceId, alice.userId, crypto.randomUUID())).choice,
		).toBeNull();
		expect(
			(await run(alice.workspaceId, alice.userId, "not-a-uuid")).choice,
		).toBeNull();
	});
});

describe("buildChannelsPage through Buffer", () => {
	async function bufferChoice(organizations: number) {
		const { alice, cooking } = await setup();
		const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
		const session = { userId: alice.userId, workspaceId: alice.workspaceId };
		const choiceId = await users.inRequest(async () => {
			const started = await startAuthorization({
				env: on,
				keyRing,
				session,
				provider: "buffer",
				query: new URLSearchParams({
					intent: "connect_buffer",
					profile: cooking.id,
					platform: "fake",
				}),
				requestId: "req",
			});
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const result = await completeCallback({
				env: on,
				keyRing,
				session,
				provider: "buffer",
				params: new URLSearchParams({
					code: makeFakeAuthorizationCode({
						handle: "bufferuser",
						accounts: organizations,
					}),
					state: new URL(started.location).searchParams.get("state") ?? "",
				}),
				requestId: "req",
			});
			return result.outcome.choiceId ?? "";
		});
		return { alice, choiceId };
	}

	it("has no usage without a Buffer credential and N of M with one", async () => {
		const { alice, choiceId } = await bufferChoice(1);
		const page = await users.inRequest(() =>
			buildChannelsPage({
				env: on,
				workspaceId: alice.workspaceId,
				profile: undefined,
				userId: alice.userId,
				choice: choiceId,
			}),
		);
		expect(page.buffer).toEqual({ used: 0, limit: 3 });
		expect(page.choice).toMatchObject({
			viaBuffer: true,
			bufferRemaining: 3,
			platform: "fake",
		});
		expect(page.choice?.candidates).toHaveLength(3);
		const other = await setup();
		const none = await users.inRequest(() =>
			buildChannelsPage({
				env: on,
				workspaceId: other.bob.workspaceId,
				profile: undefined,
			}),
		);
		expect(none.buffer).toBeNull();
	});

	it("returns the organizations as candidates with no platform", async () => {
		const { alice, choiceId } = await bufferChoice(2);
		const page = await users.inRequest(() =>
			buildChannelsPage({
				env: on,
				workspaceId: alice.workspaceId,
				profile: undefined,
				userId: alice.userId,
				choice: choiceId,
			}),
		);
		expect(page.choice?.candidates.map((c) => c.platform)).toEqual([
			null,
			null,
		]);
		expect(page.choice?.viaBuffer).toBe(true);
	});
});
