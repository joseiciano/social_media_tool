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
import { listFakeCalls } from "../providers/fake/calls";
import { createChannel, listChannels } from "../stores/channel-store";
import { upsertCredential } from "../stores/credential-store";
import { ChannelNotFoundError } from "../stores/errors";
import { disconnectChannel } from "./disconnect-channel";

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

async function setup() {
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const { alice, bob } = await users.pair();
	const profileOf = async (workspaceId: string) => {
		const r = await getDb().query(
			"SELECT id FROM profile WHERE workspace_id = $1",
			[workspaceId],
		);
		return z.string().parse(r.rows[0]?.id);
	};
	return users.inRequest(async () => ({
		keyRing,
		alice: { ...alice, profileId: await profileOf(alice.workspaceId) },
		bob: { ...bob, profileId: await profileOf(bob.workspaceId) },
	}));
}
type Ctx = Awaited<ReturnType<typeof setup>>;
type Person = Ctx["alice"];

async function credentialFor(ctx: Ctx, who: Person, account: string) {
	const stored = await upsertCredential({
		keyRing: ctx.keyRing,
		workspaceId: who.workspaceId,
		provider: "fake",
		credential: {
			externalAccountId: account,
			secret: {
				accessToken: "fake-at-1",
				refreshToken: `fake-rt-${crypto.randomUUID()}`,
				handle: account,
				accountCount: 3,
			},
			accessExpiresAt: new Date(Date.now() + 3_600_000),
			refreshExpiresAt: null,
			scopes: ["fake.read"],
		},
	});
	return stored.id;
}

const addChannel = (who: Person, credentialId: string, vendorId: string) =>
	createChannel(who.workspaceId, {
		profileId: who.profileId,
		platform: "fake",
		externalAccountId: vendorId,
		handle: `@${vendorId}`,
		displayName: vendorId,
		publishVia: "api",
		credentialId,
		vendorChannelId: vendorId,
	});

const credentialExists = async (id: string) =>
	(await getDb().query("SELECT 1 FROM provider_credential WHERE id = $1", [id]))
		.rows.length === 1;

describe("disconnectChannel", () => {
	it("deletes the channel, then the release job revokes once and deletes the credential", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const credentialId = await credentialFor(ctx, ctx.alice, "solo");
			const channel = await addChannel(ctx.alice, credentialId, "solo-1");
			const result = await disconnectChannel({
				workspaceId: ctx.alice.workspaceId,
				channelId: channel.id,
				requestId: "req-d",
			});
			expect(result).toEqual({ credentialId });
			expect(await listChannels(ctx.alice.workspaceId)).toEqual([]);
			expect(logs.find((l) => l.includes('"channel_disconnected"'))).toContain(
				`"channelId":"${channel.id}"`,
			);
			expect(logs.join("\n")).toContain('"job_started"');
			await vi.waitFor(
				async () => {
					expect(await credentialExists(credentialId)).toBe(false);
					expect(
						(await listFakeCalls(on, credentialId)).filter(
							(call) => call.call === "revoke",
						),
					).toHaveLength(1);
				},
				{ timeout: 15_000, interval: 200 },
			);
		});
	}, 30_000);

	it("keeps the credential while another channel uses it", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const credentialId = await credentialFor(ctx, ctx.alice, "pair");
			const first = await addChannel(ctx.alice, credentialId, "pair-1");
			await addChannel(ctx.alice, credentialId, "pair-2");
			await disconnectChannel({
				workspaceId: ctx.alice.workspaceId,
				channelId: first.id,
			});
			await vi.waitFor(
				() => expect(logs.join("\n")).toContain('"job_skipped"'),
				{ timeout: 15_000, interval: 200 },
			);
			expect(await credentialExists(credentialId)).toBe(true);
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(1);
			expect(await listFakeCalls(on, credentialId)).toEqual([]);
		});
	}, 30_000);

	it("rejects a channel of another workspace and changes nothing", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const credentialId = await credentialFor(ctx, ctx.bob, "bobs");
			const channel = await addChannel(ctx.bob, credentialId, "bobs-1");
			await expect(
				disconnectChannel({
					workspaceId: ctx.alice.workspaceId,
					channelId: channel.id,
				}),
			).rejects.toBeInstanceOf(ChannelNotFoundError);
			expect(await listChannels(ctx.bob.workspaceId)).toHaveLength(1);
			expect(await credentialExists(credentialId)).toBe(true);
			expect(logs.join("\n")).not.toContain('"channel_disconnected"');
		});
	});

	it("rejects an id that is not a UUID and an unknown channel", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			for (const channelId of ["nope", crypto.randomUUID()]) {
				await expect(
					disconnectChannel({ workspaceId: ctx.alice.workspaceId, channelId }),
				).rejects.toBeInstanceOf(ChannelNotFoundError);
			}
		});
	});
});
