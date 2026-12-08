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
import { listFakeCalls } from "../providers/fake/calls";
import { listChannels } from "../stores/channel-store";
import { markReconnectNeeded } from "../stores/credential-store";
import { completeCallback } from "./complete-callback";
import { startAuthorization } from "./start-authorization";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const on: Env = { ...env, DEV_ROUTES: "1" };

async function setup() {
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const { alice, bob } = await users.pair();
	const profileOf = (workspaceId: string) =>
		users.inRequest(async () => {
			const r = await getDb().query(
				"SELECT id FROM profile WHERE workspace_id = $1",
				[workspaceId],
			);
			return z.string().parse(r.rows[0]?.id);
		});
	return {
		keyRing,
		alice: { ...alice, profileId: await profileOf(alice.workspaceId) },
		bob: { ...bob, profileId: await profileOf(bob.workspaceId) },
	};
}
type Ctx = Awaited<ReturnType<typeof setup>>;
type Person = Ctx["alice"];

function start(ctx: Ctx, who: Person, query: Record<string, string>) {
	return startAuthorization({
		env: on,
		keyRing: ctx.keyRing,
		session: who,
		provider: "fake",
		query: new URLSearchParams(query),
		requestId: "req-r",
	});
}

async function stateOf(ctx: Ctx, who: Person, query: Record<string, string>) {
	const result = await start(ctx, who, query);
	if (result.kind !== "redirect") throw new Error("expected a redirect");
	return new URL(result.location).searchParams.get("state") ?? "";
}

function callback(ctx: Ctx, who: Person, handle: string, state: string) {
	return completeCallback({
		env: on,
		keyRing: ctx.keyRing,
		session: who,
		provider: "fake",
		params: new URLSearchParams({
			code: makeFakeAuthorizationCode({ handle, accounts: 1 }),
			state,
		}),
		requestId: "req-r",
	});
}

async function connect(ctx: Ctx, who: Person, handle: string) {
	const state = await stateOf(ctx, who, {
		intent: "connect",
		profile: who.profileId,
		platform: "fake",
	});
	await callback(ctx, who, handle, state);
	const channel = (await listChannels(who.workspaceId)).find(
		(item) => item.handle === `@${handle}`,
	);
	if (!channel) throw new Error("channel missing");
	return channel;
}

async function snapshot(workspaceId: string) {
	const channels = await getDb().query(
		"SELECT * FROM channel WHERE workspace_id = $1 ORDER BY id",
		[workspaceId],
	);
	const credentials = await getDb().query(
		"SELECT id, external_account_id, version, status, status_reason, secret, secret_key_id FROM provider_credential WHERE workspace_id = $1 ORDER BY id",
		[workspaceId],
	);
	return { channels: channels.rows, credentials: credentials.rows };
}

async function expire(who: Person, channelId: string) {
	const row = await getDb().query<{ credential_id: string }>(
		"SELECT credential_id FROM channel WHERE id = $1",
		[channelId],
	);
	await markReconnectNeeded(getDb(), {
		workspaceId: who.workspaceId,
		credentialId: z.string().parse(row.rows[0]?.credential_id),
		reason: "access removed",
	});
}

const revokeCount = async () =>
	(await listFakeCalls(on)).filter((call) => call.call === "revoke").length;

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());

describe("reconnect start", () => {
	it("needs a channel of the session workspace and takes profile and platform from it", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const channel = await connect(ctx, ctx.alice, "ada");
			const noChannel = await start(ctx, ctx.alice, { intent: "reconnect" });
			expect(noChannel).toMatchObject({
				kind: "result",
				outcome: { code: "invalid_request" },
			});
			const foreign = await start(ctx, ctx.bob, {
				intent: "reconnect",
				channel: channel.id,
			});
			expect(foreign).toMatchObject({
				kind: "result",
				outcome: { code: "invalid_request" },
			});
			const ok = await start(ctx, ctx.alice, {
				intent: "reconnect",
				channel: channel.id,
			});
			expect(ok.kind).toBe("redirect");
			const attempt = await getDb().query(
				"SELECT intent, profile_id, platform, channel_id FROM oauth_attempt WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			expect(attempt.rows).toEqual([
				{
					intent: "reconnect",
					profile_id: ctx.alice.profileId,
					platform: "fake",
					channel_id: channel.id,
				},
			]);
		});
	});
});

describe("reconnect callback", () => {
	it("the same account restores active, keeps the channel row and bumps the credential version", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const channel = await connect(ctx, ctx.alice, "ada");
			await expire(ctx.alice, channel.id);
			const before = await snapshot(ctx.alice.workspaceId);
			expect(before.credentials[0]).toMatchObject({
				status: "reconnect_needed",
				status_reason: "access removed",
			});
			const state = await stateOf(ctx, ctx.alice, {
				intent: "reconnect",
				channel: channel.id,
			});
			const result = await callback(ctx, ctx.alice, "ada", state);
			expect(result.location).toBe(
				`/channels?result=reconnected&provider=fake&channel=${channel.id}`,
			);
			const after = await snapshot(ctx.alice.workspaceId);
			expect(after.channels).toEqual(before.channels);
			expect(after.credentials).toHaveLength(1);
			expect(after.credentials[0]).toMatchObject({
				id: before.credentials[0]?.id,
				status: "active",
				status_reason: null,
				version: Number(before.credentials[0]?.version) + 1,
			});
			expect(after.credentials[0]?.secret).not.toEqual(
				before.credentials[0]?.secret,
			);
			expect(logs.join("\n")).toContain("credential_reconnect_cleared");
		});
	});

	it("another account leaves the channel and its credential alone, names the handle, and has the release job revoke and delete the new authorization", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const channel = await connect(ctx, ctx.alice, "ada");
			await expire(ctx.alice, channel.id);
			const before = await snapshot(ctx.alice.workspaceId);
			const revokes = await revokeCount();
			const state = await stateOf(ctx, ctx.alice, {
				intent: "reconnect",
				channel: channel.id,
			});
			const result = await callback(ctx, ctx.alice, "grace", state);
			expect(result.location).toBe(
				`/channels?result=wrong_account&provider=fake&channel=${channel.id}`,
			);
			expect(result.location).not.toContain("grace");
			expect(result.outcome).toMatchObject({ signedInAs: "@grace" });
			expect(logs.join("\n")).not.toContain("credential_reconnect_cleared");
			await vi.waitFor(
				async () => {
					const after = await snapshot(ctx.alice.workspaceId);
					expect(after.channels).toEqual(before.channels);
					expect(after.credentials).toEqual(before.credentials);
					expect(await revokeCount()).toBe(revokes + 1);
				},
				{ timeout: 15_000, interval: 200 },
			);
		});
	});

	it("does not revoke an authorization that another channel already uses", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const ada = await connect(ctx, ctx.alice, "ada");
			await connect(ctx, ctx.alice, "grace");
			await expire(ctx.alice, ada.id);
			const before = await snapshot(ctx.alice.workspaceId);
			const revokes = await revokeCount();
			const state = await stateOf(ctx, ctx.alice, {
				intent: "reconnect",
				channel: ada.id,
			});
			const result = await callback(ctx, ctx.alice, "grace", state);
			expect(result.outcome.code).toBe("wrong_account");
			expect(await snapshot(ctx.alice.workspaceId)).toEqual(before);
			expect(await revokeCount()).toBe(revokes);
		});
	});

	it("a failed revoke is logged, the credential is still deleted and the answer is wrong_account", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const channel = await connect(ctx, ctx.alice, "ada");
			await env.HEARTBEAT_KV.put("fake:fault:revoke", "permanent", {
				expirationTtl: 60,
			});
			const state = await stateOf(ctx, ctx.alice, {
				intent: "reconnect",
				channel: channel.id,
			});
			const result = await callback(ctx, ctx.alice, "grace", state);
			expect(result.outcome.code).toBe("wrong_account");
			await vi.waitFor(
				async () => {
					expect(logs.join("\n")).toContain("revoke_failed");
					const left = await getDb().query(
						"SELECT 1 FROM provider_credential WHERE workspace_id = $1 AND external_account_id = 'grace'",
						[ctx.alice.workspaceId],
					);
					expect(left.rows).toHaveLength(0);
				},
				{ timeout: 15_000, interval: 200 },
			);
		});
	});

	it("a denied sign-in is a cancelled result and changes nothing", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const channel = await connect(ctx, ctx.alice, "ada");
			const before = await snapshot(ctx.alice.workspaceId);
			const state = await stateOf(ctx, ctx.alice, {
				intent: "reconnect",
				channel: channel.id,
			});
			const result = await completeCallback({
				env: on,
				keyRing: ctx.keyRing,
				session: ctx.alice,
				provider: "fake",
				params: new URLSearchParams({ error: "access_denied", state }),
				requestId: "req-r",
			});
			expect(result.location).toBe("/channels?result=cancelled&provider=fake");
			expect(await snapshot(ctx.alice.workspaceId)).toEqual(before);
		});
	});
});
