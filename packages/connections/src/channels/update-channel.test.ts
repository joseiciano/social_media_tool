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
import { createChannel } from "../stores/channel-store";
import { upsertCredential } from "../stores/credential-store";
import {
	ChannelNotFoundError,
	ChannelProfileNotFoundError,
} from "../stores/errors";
import { updateChannel } from "./update-channel";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());

async function profileOf(workspaceId: string): Promise<string> {
	const r = await getDb().query(
		"SELECT id FROM profile WHERE workspace_id = $1 ORDER BY created_at LIMIT 1",
		[workspaceId],
	);
	return z.string().parse(r.rows[0]?.id);
}

async function newProfile(workspaceId: string, name: string): Promise<string> {
	const r = await getDb().query(
		"INSERT INTO profile (workspace_id, name, color) VALUES ($1, $2, 'sky') RETURNING id",
		[workspaceId, name],
	);
	return z.string().parse(r.rows[0]?.id);
}

async function setup() {
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const { alice, bob } = await users.pair();
	return users.inRequest(async () => {
		const make = async (who: { workspaceId: string }, account: string) => {
			const profileId = await profileOf(who.workspaceId);
			const stored = await upsertCredential({
				keyRing,
				workspaceId: who.workspaceId,
				provider: "fake",
				credential: {
					externalAccountId: account,
					secret: {
						accessToken: "fake-at-1",
						refreshToken: `fake-rt-${crypto.randomUUID()}`,
						handle: account,
						accountCount: 1,
					},
					accessExpiresAt: new Date(Date.now() + 3_600_000),
					refreshExpiresAt: null,
					scopes: ["fake.read"],
				},
			});
			const channel = await createChannel(who.workspaceId, {
				profileId,
				platform: "fake",
				externalAccountId: account,
				handle: `@${account}`,
				displayName: account,
				publishVia: "api",
				credentialId: stored.id,
				vendorChannelId: account,
			});
			return { profileId, channel };
		};
		return {
			alice: { ...alice, ...(await make(alice, "ua")) },
			bob: { ...bob, ...(await make(bob, "ub")) },
		};
	});
}

const profileIdOfChannel = async (channelId: string) =>
	z
		.string()
		.parse(
			(
				await getDb().query("SELECT profile_id FROM channel WHERE id = $1", [
					channelId,
				])
			).rows[0]?.profile_id,
		);

describe("updateChannel", () => {
	it("moves the channel to another profile of the workspace and logs the field name", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const tech = await newProfile(ctx.alice.workspaceId, "Tech");
			const result = await updateChannel({
				workspaceId: ctx.alice.workspaceId,
				channelId: ctx.alice.channel.id,
				profileId: tech,
				requestId: "req-u",
			});
			expect(result).toEqual({ changed: ["profile_id"] });
			expect(await profileIdOfChannel(ctx.alice.channel.id)).toBe(tech);
			const line = logs.find((l) => l.includes('"channel_changed"'));
			expect(line).toContain('"changedFields":["profile_id"]');
			expect(line).toContain(`"channelId":"${ctx.alice.channel.id}"`);
			expect(line).not.toContain(tech);
		});
	});

	it("a move to the current profile changes and logs nothing", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const result = await updateChannel({
				workspaceId: ctx.alice.workspaceId,
				channelId: ctx.alice.channel.id,
				profileId: ctx.alice.profileId,
			});
			expect(result).toEqual({ changed: [] });
			expect(logs.join("\n")).not.toContain('"channel_changed"');
		});
	});

	it("rejects a profile of another workspace and changes nothing", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await expect(
				updateChannel({
					workspaceId: ctx.alice.workspaceId,
					channelId: ctx.alice.channel.id,
					profileId: ctx.bob.profileId,
				}),
			).rejects.toBeInstanceOf(ChannelProfileNotFoundError);
			expect(await profileIdOfChannel(ctx.alice.channel.id)).toBe(
				ctx.alice.profileId,
			);
			expect(logs.join("\n")).not.toContain('"channel_changed"');
		});
	});

	it("rejects a channel of another workspace and changes nothing", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const tech = await newProfile(ctx.alice.workspaceId, "Tech");
			await expect(
				updateChannel({
					workspaceId: ctx.alice.workspaceId,
					channelId: ctx.bob.channel.id,
					profileId: tech,
				}),
			).rejects.toBeInstanceOf(ChannelNotFoundError);
			expect(await profileIdOfChannel(ctx.bob.channel.id)).toBe(
				ctx.bob.profileId,
			);
		});
	});

	it("rejects ids that are not UUIDs", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await expect(
				updateChannel({
					workspaceId: ctx.alice.workspaceId,
					channelId: "nope",
				}),
			).rejects.toBeInstanceOf(ChannelNotFoundError);
			await expect(
				updateChannel({
					workspaceId: ctx.alice.workspaceId,
					channelId: ctx.alice.channel.id,
					profileId: "nope",
				}),
			).rejects.toBeInstanceOf(ChannelProfileNotFoundError);
		});
	});
});
