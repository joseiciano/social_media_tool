import { introspectWorkflowInstance } from "cloudflare:test";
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
import { disconnectChannel } from "../../channels/disconnect-channel";
import { withChannelCredential } from "../../credentials/with-channel-credential";
import { createKeyRing } from "../../crypto/key-ring";
import { ReconnectNeededError } from "../../errors";
import { credentialReleaseJobId } from "../../jobs/credential-release";
import { completeCallback } from "../../oauth/complete-callback";
import { startAuthorization } from "../../oauth/start-authorization";
import { listProviders } from "../../registry";
import { listChannels } from "../../stores/channel-store";
import { getCredential } from "../../stores/credential-store";
import {
	createFakeTikTok,
	FAKE_TIKTOK_ACCOUNT_1,
	type FakeTikTok,
	type FakeTikTokAccount,
	type FakeTikTokOptions,
} from "./fake-tiktok";
import { TikTokSecret } from "./secret";
import { CREATOR_INFO_URL, REVOKE_URL, TOKEN_URL } from "./tiktok-api";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const workflow = (env as unknown as Record<string, Workflow>)
	.CREDENTIAL_RELEASE_WORKFLOW as Workflow;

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
	const { alice } = await users.pair();
	const profileId = await users.inRequest(async () => {
		const r = await getDb().query(
			"SELECT id FROM profile WHERE workspace_id = $1",
			[alice.workspaceId],
		);
		return z.string().parse(r.rows[0]?.id);
	});
	return { keyRing, who: { ...alice, profileId } };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

const start = (ctx: Ctx, fake: FakeTikTok) =>
	startAuthorization({
		env,
		keyRing: ctx.keyRing,
		session: ctx.who,
		provider: "tiktok",
		query: new URLSearchParams({
			intent: "connect",
			profile: ctx.who.profileId,
			platform: "tiktok",
		}),
		requestId: "req-tiktok",
		fetch: fake.fetch,
	});

const callback = (ctx: Ctx, fake: FakeTikTok, params: URLSearchParams) =>
	completeCallback({
		env,
		keyRing: ctx.keyRing,
		session: ctx.who,
		provider: "tiktok",
		params,
		requestId: "req-tiktok",
		fetch: fake.fetch,
	});

/** One full sign-in: start, the user signs in at TikTok, the callback runs. */
async function connect(ctx: Ctx, fake: FakeTikTok, account: FakeTikTokAccount) {
	const started = await start(ctx, fake);
	if (started.kind !== "redirect") throw new Error("expected a redirect");
	const params = fake.approve(account);
	params.set("state", fake.stateOf(started.location));
	return { started, done: await callback(ctx, fake, params) };
}

async function connected(ctx: Ctx, options: FakeTikTokOptions = {}) {
	const fake = createFakeTikTok(options);
	await connect(ctx, fake, FAKE_TIKTOK_ACCOUNT_1);
	const [channel] = await listChannels(ctx.who.workspaceId);
	if (!channel) throw new Error("expected a channel");
	const row = await getDb().query<{ credential_id: string }>(
		"SELECT credential_id FROM channel WHERE id = $1",
		[channel.id],
	);
	return {
		fake,
		channel,
		credentialId: z.string().parse(row.rows[0]?.credential_id),
	};
}

const setExpiry = (credentialId: string, endsInMs: number) =>
	getDb().query(
		"UPDATE provider_credential SET access_expires_at = $2 WHERE id = $1",
		[credentialId, new Date(Date.now() + endsInMs)],
	);

const storedSecret = (ctx: Ctx, credentialId: string) =>
	getCredential({
		keyRing: ctx.keyRing,
		workspaceId: ctx.who.workspaceId,
		credentialId,
		secretSchema: TikTokSecret,
	});

describe("connect TikTok through the app", () => {
	it("start sends the user to TikTok with the client key, the scopes and no code challenge", async () => {
		const ctx = await setup();
		const fake = createFakeTikTok();
		await users.inRequest(async () => {
			const started = await start(ctx, fake);
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const url = new URL(started.location);
			expect(url.origin + url.pathname).toBe(
				"https://www.tiktok.com/v2/auth/authorize/",
			);
			expect(url.searchParams.get("client_key")).toBe("fake-tiktok-client-key");
			expect(url.searchParams.get("redirect_uri")).toBe(
				`${env.BETTER_AUTH_URL}/connect/tiktok/callback`,
			);
			expect(url.searchParams.get("scope")).toBe(
				"user.info.basic,user.info.stats,video.publish,video.list",
			);
			expect(url.searchParams.has("code_challenge")).toBe(false);
			expect(url.searchParams.has("code_challenge_method")).toBe(false);
		});
	});

	it("the callback creates a channel with the @username, published through the API, a 2-hour access token and a 180-day refresh end", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const fake = createFakeTikTok();
			const { done } = await connect(ctx, fake, FAKE_TIKTOK_ACCOUNT_1);
			expect(done.location).toBe("/channels?result=connected&provider=tiktok");
			const channels = await listChannels(ctx.who.workspaceId);
			expect(channels).toHaveLength(1);
			expect(channels[0]).toMatchObject({
				platform: "tiktok",
				provider: "tiktok",
				vendorChannelId: FAKE_TIKTOK_ACCOUNT_1.openId,
				handle: "@firstcreator",
				displayName: "First Creator",
				publishVia: "api",
				profileId: ctx.who.profileId,
				status: "active",
			});
			const row = await getDb().query<{
				publish_via: string;
				at: Date;
				rt: Date;
			}>(
				"SELECT c.publish_via, p.access_expires_at AS at, p.refresh_expires_at AS rt FROM channel c JOIN provider_credential p ON p.id = c.credential_id WHERE c.workspace_id = $1",
				[ctx.who.workspaceId],
			);
			expect(row.rows[0]?.publish_via).toBe("api");
			const lifetime = (row.rows[0]?.at.getTime() ?? 0) - Date.now();
			expect(lifetime).toBeGreaterThan(7200_000 - 60_000);
			expect(lifetime).toBeLessThanOrEqual(7200_000 + 1000);
			const refreshLife = (row.rows[0]?.rt.getTime() ?? 0) - Date.now();
			expect(refreshLife).toBeGreaterThan(15_552_000_000 - 60_000);
			expect(refreshLife).toBeLessThanOrEqual(15_552_000_000 + 1000);
		});
	});

	it("with creator info failing, the channel gets @display_name (the log line is tested in oauth.test.ts: core gives completeAuthorization a no-op log)", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const fake = createFakeTikTok({ creatorInfoFailure: { status: 500 } });
			const { done } = await connect(ctx, fake, FAKE_TIKTOK_ACCOUNT_1);
			expect(done.location).toBe("/channels?result=connected&provider=tiktok");
			const [channel] = await listChannels(ctx.who.workspaceId);
			expect(channel?.handle).toBe("@First Creator");
			expect(fake.calls.some((call) => call.url === CREATOR_INFO_URL)).toBe(
				true,
			);
		});
	});

	it("a refused sign-in creates nothing and calls TikTok never", async () => {
		const ctx = await setup();
		const fake = createFakeTikTok();
		await users.inRequest(async () => {
			const started = await start(ctx, fake);
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const done = await callback(
				ctx,
				fake,
				new URLSearchParams({
					error: "access_denied",
					state: fake.stateOf(started.location),
				}),
			);
			expect(done.outcome.code).not.toBe("connected");
			expect(await listChannels(ctx.who.workspaceId)).toHaveLength(0);
			expect(fake.calls).toEqual([]);
		});
	});

	it("keeps tokens, code and client secret out of the database in plain text and out of the logs", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const fake = createFakeTikTok();
			await connect(ctx, fake, FAKE_TIKTOK_ACCOUNT_1);
			const rows = await getDb().query(
				"SELECT encode(secret, 'escape') AS blob FROM provider_credential WHERE workspace_id = $1",
				[ctx.who.workspaceId],
			);
			const blob = z.string().parse(rows.rows[0]?.blob);
			expect(blob).not.toContain("fake-access-token");
			expect(blob).not.toContain("fake-refresh-token");
			const token = fake.calls.find((call) => call.url === TOKEN_URL);
			const text = logs.join("\n");
			for (const value of [
				"fake-access-token",
				"fake-refresh-token",
				token?.body?.get("code") ?? "",
				"fake-tiktok-client-secret",
			]) {
				expect(value).not.toBe("");
				expect(text).not.toContain(value);
			}
		});
	});
});

describe("a TikTok sign-in through withChannelCredential", () => {
	const use = (ctx: Ctx, fake: FakeTikTok, channelId: string) =>
		withChannelCredential(
			{ env, keyRing: ctx.keyRing, fetch: fake.fetch },
			channelId,
			ctx.who.workspaceId,
			async (_adapter, cred) => TikTokSecret.parse(cred.secret),
		);

	const refreshEnd = async (credentialId: string) => {
		const row = await getDb().query<{ rt: Date }>(
			"SELECT refresh_expires_at AS rt FROM provider_credential WHERE id = $1",
			[credentialId],
		);
		return row.rows[0]?.rt.getTime() ?? 0;
	};

	it("stores a new refresh token on each refresh and the refresh end never moves later", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { fake, channel, credentialId } = await connected(ctx);
			const original = (await storedSecret(ctx, credentialId)).secret;
			const firstEnd = await refreshEnd(credentialId);

			await setExpiry(credentialId, 60_000);
			const first = await use(ctx, fake, channel.id);
			expect(first.refreshToken).not.toBe(original.refreshToken);
			expect((await storedSecret(ctx, credentialId)).secret.refreshToken).toBe(
				first.refreshToken,
			);
			expect(await refreshEnd(credentialId)).toBeLessThanOrEqual(firstEnd);

			await setExpiry(credentialId, 60_000);
			const second = await use(ctx, fake, channel.id);
			expect(second.refreshToken).not.toBe(first.refreshToken);
			expect((await storedSecret(ctx, credentialId)).secret.refreshToken).toBe(
				second.refreshToken,
			);
			expect(await refreshEnd(credentialId)).toBeLessThanOrEqual(firstEnd);
			expect(fake.liveRefreshTokens()).toEqual([second.refreshToken]);
			expect(
				fake.calls.filter(
					(call) =>
						call.url === TOKEN_URL &&
						call.body?.get("grant_type") === "refresh_token",
				),
			).toHaveLength(2);
			expect(logs.join("\n")).not.toContain(second.refreshToken);
		});
	});

	it("a refresh with the old token reused (400 invalid_grant) marks the sign-in reconnect needed", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channel, credentialId } = await connected(ctx);
			const otherFake = createFakeTikTok();
			await setExpiry(credentialId, 60_000);
			await expect(use(ctx, otherFake, channel.id)).rejects.toBeInstanceOf(
				ReconnectNeededError,
			);
			const status = await getDb().query<{ status: string }>(
				"SELECT status FROM provider_credential WHERE id = $1",
				[credentialId],
			);
			expect(status.rows[0]?.status).toBe("reconnect_needed");
		});
	});
});

describe("disconnect TikTok", () => {
	it("lists TikTok as configured, able to refresh and to revoke", () => {
		expect(listProviders(env).find((p) => p.id === "tiktok")).toMatchObject({
			displayName: "TikTok",
			platforms: ["tiktok"],
			configured: true,
			revokes: true,
			refreshes: true,
		});
	});

	it("sends the revoke form with the client key, the client secret and the token, then removes the credential", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { fake, channel, credentialId } = await connected(ctx);
			const accessToken = (await storedSecret(ctx, credentialId)).secret
				.accessToken;
			vi.spyOn(globalThis, "fetch").mockImplementation(fake.fetch);
			const startedAt = Date.now();
			const id = credentialReleaseJobId(credentialId, startedAt);
			await using instance = await introspectWorkflowInstance(workflow, id);
			await instance.modify(async (m) => {
				await m.disableSleeps();
				await m.disableRetryDelays();
			});
			const clock = vi.spyOn(Date, "now").mockReturnValue(startedAt);
			await disconnectChannel({
				workspaceId: ctx.who.workspaceId,
				channelId: channel.id,
			});
			clock.mockRestore();
			await instance.waitForStatus("complete");
			await vi.waitFor(async () => {
				const rows = await getDb().query(
					"SELECT 1 FROM provider_credential WHERE id = $1",
					[credentialId],
				);
				expect(rows.rows).toHaveLength(0);
			});
			const revokes = fake.calls.filter((call) => call.url === REVOKE_URL);
			expect(revokes).toHaveLength(1);
			expect(Object.fromEntries(revokes[0]?.body ?? [])).toEqual({
				client_key: "fake-tiktok-client-key",
				client_secret: "fake-tiktok-client-secret",
				token: accessToken,
			});
			expect(logs.some((line) => line.includes('"revoke_succeeded"'))).toBe(
				true,
			);
			expect(logs.join("\n")).not.toContain(accessToken);
		});
	});
});
