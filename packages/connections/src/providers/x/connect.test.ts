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
	createFakeX,
	FAKE_X_ACCOUNT_1,
	type FakeX,
	type FakeXAccount,
	type FakeXOptions,
} from "./fake-x";
import { challengeOf } from "./oauth";
import { XSecret } from "./secret";
import { REVOKE_URL, TOKEN_URL } from "./x-api";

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

const start = (ctx: Ctx, x: FakeX) =>
	startAuthorization({
		env,
		keyRing: ctx.keyRing,
		session: ctx.who,
		provider: "x",
		query: new URLSearchParams({
			intent: "connect",
			profile: ctx.who.profileId,
			platform: "x",
		}),
		requestId: "req-x",
		fetch: x.fetch,
	});

const callback = (ctx: Ctx, x: FakeX, params: URLSearchParams) =>
	completeCallback({
		env,
		keyRing: ctx.keyRing,
		session: ctx.who,
		provider: "x",
		params,
		requestId: "req-x",
		fetch: x.fetch,
	});

/** One full sign-in: start, the user signs in at X, the callback runs. */
async function connect(ctx: Ctx, x: FakeX, account: FakeXAccount) {
	const started = await start(ctx, x);
	if (started.kind !== "redirect") throw new Error("expected a redirect");
	const params = x.approve(account);
	params.set("state", x.stateOf(started.location));
	return { started, done: await callback(ctx, x, params) };
}

async function connected(ctx: Ctx, options: FakeXOptions = {}) {
	const x = createFakeX(options);
	await connect(ctx, x, FAKE_X_ACCOUNT_1);
	const [channel] = await listChannels(ctx.who.workspaceId);
	if (!channel) throw new Error("expected a channel");
	const row = await getDb().query<{ credential_id: string }>(
		"SELECT credential_id FROM channel WHERE id = $1",
		[channel.id],
	);
	return {
		x,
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
		secretSchema: XSecret,
	});

describe("connect X through the app", () => {
	it("start sends the user to X with a challenge that is the hash of the verifier the token call then uses", async () => {
		const ctx = await setup();
		const x = createFakeX();
		await users.inRequest(async () => {
			const started = await start(ctx, x);
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const url = new URL(started.location);
			expect(url.origin + url.pathname).toBe(
				"https://x.com/i/oauth2/authorize",
			);
			expect(url.searchParams.get("redirect_uri")).toBe(
				`${env.BETTER_AUTH_URL}/connect/x/callback`,
			);
			expect(url.searchParams.get("code_challenge_method")).toBe("S256");
			const params = x.approve(FAKE_X_ACCOUNT_1);
			params.set("state", x.stateOf(started.location));
			await callback(ctx, x, params);
			const token = x.calls.find((call) => call.url === TOKEN_URL);
			const verifier = token?.body?.get("code_verifier") ?? "";
			expect(verifier).toHaveLength(64);
			expect(await challengeOf(verifier)).toBe(
				url.searchParams.get("code_challenge"),
			);
			expect(token?.authorization).toMatch(/^Basic /);
		});
	});

	it("the callback creates a channel with the @username, published through the API, and a 2-hour access token", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const x = createFakeX();
			const { done } = await connect(ctx, x, FAKE_X_ACCOUNT_1);
			expect(done.location).toBe("/channels?result=connected&provider=x");
			const channels = await listChannels(ctx.who.workspaceId);
			expect(channels).toHaveLength(1);
			expect(channels[0]).toMatchObject({
				platform: "x",
				provider: "x",
				vendorChannelId: FAKE_X_ACCOUNT_1.id,
				handle: "@firstaccount",
				displayName: "First Account",
				publishVia: "api",
				profileId: ctx.who.profileId,
				status: "active",
			});
			const row = await getDb().query<{ publish_via: string; at: Date }>(
				"SELECT c.publish_via, p.access_expires_at AS at FROM channel c JOIN provider_credential p ON p.id = c.credential_id WHERE c.workspace_id = $1",
				[ctx.who.workspaceId],
			);
			expect(row.rows[0]?.publish_via).toBe("api");
			const lifetime = (row.rows[0]?.at.getTime() ?? 0) - Date.now();
			expect(lifetime).toBeGreaterThan(7200_000 - 60_000);
			expect(lifetime).toBeLessThanOrEqual(7200_000 + 1000);
			expect(
				x.calls.filter((call) => call.url.endsWith("/users/me")),
			).toHaveLength(1);
		});
	});

	it("a token answer with no refresh token connects nothing", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { done } = await connect(
				ctx,
				createFakeX({ noRefreshToken: true }),
				FAKE_X_ACCOUNT_1,
			);
			expect(done.location).toBe("/channels?result=failed&provider=x");
			expect(await listChannels(ctx.who.workspaceId)).toHaveLength(0);
			const rows = await getDb().query(
				"SELECT 1 FROM provider_credential WHERE workspace_id = $1",
				[ctx.who.workspaceId],
			);
			expect(rows.rows).toHaveLength(0);
		});
	});

	it("a refused sign-in creates nothing and calls X never", async () => {
		const ctx = await setup();
		const x = createFakeX();
		await users.inRequest(async () => {
			const started = await start(ctx, x);
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const done = await callback(
				ctx,
				x,
				new URLSearchParams({
					error: "access_denied",
					state: x.stateOf(started.location),
				}),
			);
			expect(done.outcome.code).not.toBe("connected");
			expect(await listChannels(ctx.who.workspaceId)).toHaveLength(0);
			expect(x.calls).toEqual([]);
		});
	});

	it("keeps tokens, code and verifier out of the database in plain text and out of the logs", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const x = createFakeX();
			await connect(ctx, x, FAKE_X_ACCOUNT_1);
			const rows = await getDb().query(
				"SELECT encode(secret, 'escape') AS blob FROM provider_credential WHERE workspace_id = $1",
				[ctx.who.workspaceId],
			);
			const blob = z.string().parse(rows.rows[0]?.blob);
			expect(blob).not.toContain("fake-access-token");
			expect(blob).not.toContain("fake-refresh-token");
			const token = x.calls.find((call) => call.url === TOKEN_URL);
			const text = logs.join("\n");
			for (const value of [
				"fake-access-token",
				"fake-refresh-token",
				token?.body?.get("code") ?? "",
				token?.body?.get("code_verifier") ?? "",
				"fake-x-client-secret",
			]) {
				expect(value).not.toBe("");
				expect(text).not.toContain(value);
			}
		});
	});
});

describe("an X sign-in through withChannelCredential", () => {
	const use = (ctx: Ctx, x: FakeX, channelId: string) =>
		withChannelCredential(
			{ env, keyRing: ctx.keyRing, fetch: x.fetch },
			channelId,
			ctx.who.workspaceId,
			async (_adapter, cred) => XSecret.parse(cred.secret),
		);

	it("stores a new refresh token on each refresh, and the old one is refused", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { x, channel, credentialId } = await connected(ctx);
			const original = (await storedSecret(ctx, credentialId)).secret;

			await setExpiry(credentialId, 60_000);
			const first = await use(ctx, x, channel.id);
			expect(first.refreshToken).not.toBe(original.refreshToken);
			expect((await storedSecret(ctx, credentialId)).secret.refreshToken).toBe(
				first.refreshToken,
			);

			await setExpiry(credentialId, 60_000);
			const second = await use(ctx, x, channel.id);
			expect(second.refreshToken).not.toBe(first.refreshToken);
			expect((await storedSecret(ctx, credentialId)).secret.refreshToken).toBe(
				second.refreshToken,
			);
			expect(x.liveRefreshTokens()).toEqual([second.refreshToken]);
			expect(
				x.calls.filter(
					(call) =>
						call.url === TOKEN_URL &&
						call.body?.get("grant_type") === "refresh_token",
				),
			).toHaveLength(2);
			expect(logs.join("\n")).not.toContain(second.refreshToken);
		});
	});

	it("a refresh token X refuses (400 invalid_grant, as for a reuse) marks the sign-in reconnect needed", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channel, credentialId } = await connected(ctx);
			const otherX = createFakeX();
			await setExpiry(credentialId, 60_000);
			await expect(use(ctx, otherX, channel.id)).rejects.toBeInstanceOf(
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

describe("disconnect X", () => {
	it("lists X as configured, able to refresh and to revoke", () => {
		expect(listProviders(env).find((p) => p.id === "x")).toMatchObject({
			displayName: "X",
			platforms: ["x"],
			configured: true,
			revokes: true,
			refreshes: true,
		});
	});

	it("sends the revoke request with the refresh token and the Basic header, then removes the credential", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { x, channel, credentialId } = await connected(ctx);
			const refreshToken = (await storedSecret(ctx, credentialId)).secret
				.refreshToken;
			vi.spyOn(globalThis, "fetch").mockImplementation(x.fetch);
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
			const revokes = x.calls.filter((call) => call.url === REVOKE_URL);
			expect(revokes).toHaveLength(1);
			expect(revokes[0]?.body?.get("token")).toBe(refreshToken);
			expect(revokes[0]?.authorization).toBe(
				`Basic ${btoa("fake-x-client-id:fake-x-client-secret")}`,
			);
			expect(x.liveRefreshTokens()).toEqual([]);
			expect(logs.some((line) => line.includes('"revoke_succeeded"'))).toBe(
				true,
			);
			expect(logs.join("\n")).not.toContain(refreshToken);
		});
	});
});
