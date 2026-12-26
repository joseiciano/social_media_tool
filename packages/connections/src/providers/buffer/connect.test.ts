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
import { withBufferCredential } from "../../buffer/with-buffer-credential";
import { chooseOrganization } from "../../channels/choose-organization";
import { createKeyRing } from "../../crypto/key-ring";
import { ReconnectNeededError } from "../../errors";
import { completeCallback } from "../../oauth/complete-callback";
import { startAuthorization } from "../../oauth/start-authorization";
import { getAdapter, listProviders } from "../../registry";
import { getChoice } from "../../stores/account-choice-store";
import {
	getActiveBufferCredential,
	getCredential,
} from "../../stores/credential-store";
import {
	createFakeBuffer,
	FAKE_BUFFER_CLIENT_SECRET,
	type FakeBuffer,
	type FakeBufferOptions,
	ORGANIZATION_1,
	ORGANIZATION_2,
} from "./fake-buffer-http";
import { challengeOf } from "./oauth";
import { BufferSecret } from "./secret";
import { bufferEnv } from "./test-support";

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

const start = (ctx: Ctx, buffer: FakeBuffer) =>
	startAuthorization({
		env: bufferEnv,
		keyRing: ctx.keyRing,
		session: ctx.who,
		provider: "buffer",
		query: new URLSearchParams({
			intent: "connect_buffer",
			profile: ctx.who.profileId,
			platform: "x",
		}),
		requestId: "req-buffer",
		fetch: buffer.fetch,
	});

const callback = (ctx: Ctx, buffer: FakeBuffer, params: URLSearchParams) =>
	completeCallback({
		env: bufferEnv,
		keyRing: ctx.keyRing,
		session: ctx.who,
		provider: "buffer",
		params,
		requestId: "req-buffer",
		fetch: buffer.fetch,
	});

/** One full sign-in: start, the user signs in at Buffer, the callback runs. */
async function connect(ctx: Ctx, buffer: FakeBuffer) {
	const started = await start(ctx, buffer);
	if (started.kind !== "redirect") throw new Error("expected a redirect");
	const done = await callback(ctx, buffer, buffer.approve(started.location));
	return { started, done };
}

async function storedCredential(ctx: Ctx) {
	const active = await getActiveBufferCredential(ctx.who.workspaceId);
	if (!active) return null;
	return getCredential({
		keyRing: ctx.keyRing,
		workspaceId: ctx.who.workspaceId,
		credentialId: active.id,
		secretSchema: BufferSecret,
	});
}

const withBuffer = async (
	options: FakeBufferOptions,
	run: (ctx: Ctx, buffer: FakeBuffer) => Promise<void>,
) => {
	const ctx = await setup();
	const buffer = createFakeBuffer(options);
	await users.inRequest(() => run(ctx, buffer));
};

describe("connect Buffer through the app", () => {
	it("sends the user to Buffer with an S256 challenge that is the hash of the verifier the token call then uses", async () => {
		await withBuffer({}, async (ctx, buffer) => {
			const { started } = await connect(ctx, buffer);
			const url = new URL(started.kind === "redirect" ? started.location : "");
			expect(url.origin + url.pathname).toBe("https://auth.buffer.com/auth");
			expect(url.searchParams.get("code_challenge_method")).toBe("S256");
			expect(url.searchParams.get("scope")).toContain("offline_access");
			expect(url.searchParams.get("redirect_uri")).toBe(
				`${env.BETTER_AUTH_URL}/connect/buffer/callback`,
			);
			const token = buffer.calls.find(
				(call) => call.form?.get("grant_type") === "authorization_code",
			);
			expect(await challengeOf(token?.form?.get("code_verifier") ?? "")).toBe(
				url.searchParams.get("code_challenge"),
			);
		});
	});

	it("a one-organization account stores a credential whose secret holds the organization", async () => {
		await withBuffer({}, async (ctx, buffer) => {
			await connect(ctx, buffer);
			const stored = await storedCredential(ctx);
			expect(stored?.secret.organizationId).toBe(ORGANIZATION_1.id);
			expect(stored?.externalAccountId).toBe("buffer-account-1");
			expect(stored?.secret.refreshToken).toBeTruthy();
		});
	});

	it("a two-organization account stores none and lists both as candidates with no platform", async () => {
		await withBuffer(
			{ organizations: [ORGANIZATION_1, ORGANIZATION_2] },
			async (ctx, buffer) => {
				const { done } = await connect(ctx, buffer);
				const stored = await storedCredential(ctx);
				expect(stored?.secret.organizationId).toBeUndefined();
				const choice = await getChoice(
					ctx.who.workspaceId,
					ctx.who.userId,
					z.string().parse(done.outcome.choiceId),
				);
				expect(
					choice?.candidates.map((c) => [c.platform, c.vendorChannelId]),
				).toEqual([
					[null, "org-1"],
					[null, "org-2"],
				]);

				const picked = await chooseOrganization({
					deps: { env: bufferEnv, keyRing: ctx.keyRing, fetch: buffer.fetch },
					workspaceId: ctx.who.workspaceId,
					userId: ctx.who.userId,
					choiceId: z.string().parse(done.outcome.choiceId),
					organizationId: "org-2",
				});
				const channels = await getChoice(
					ctx.who.workspaceId,
					ctx.who.userId,
					z.string().parse(picked.choiceId),
				);
				expect(channels?.candidates.map((c) => c.platform)).toEqual(["x"]);
				expect((await storedCredential(ctx))?.secret.organizationId).toBe(
					"org-2",
				);
			},
		);
	});

	it("selectOrganization rejects an id that is not in the account", async () => {
		await withBuffer(
			{ organizations: [ORGANIZATION_1, ORGANIZATION_2] },
			async (ctx, buffer) => {
				await connect(ctx, buffer);
				const stored = await storedCredential(ctx);
				if (!stored) throw new Error("expected a credential");
				const adapter = getAdapter("buffer", bufferEnv);
				await expect(
					adapter.selectOrganization?.(
						{
							env: bufferEnv,
							fetch: buffer.fetch,
							log: () => undefined,
							now: () => new Date(),
						},
						stored,
						"org-9",
					),
				).rejects.toMatchObject({ name: "PermanentError" });
			},
		);
	});

	it("a token answer with no refresh token connects nothing", async () => {
		await withBuffer({ noRefreshToken: true }, async (ctx, buffer) => {
			const { done } = await connect(ctx, buffer);
			expect(done.location).toBe("/channels?result=failed&provider=buffer");
			expect(await storedCredential(ctx)).toBeNull();
			const rows = await getDb().query(
				"SELECT 1 FROM provider_credential WHERE workspace_id = $1",
				[ctx.who.workspaceId],
			);
			expect(rows.rows).toHaveLength(0);
		});
	});

	it("a denied sign-in creates nothing and calls Buffer never", async () => {
		await withBuffer({}, async (ctx, buffer) => {
			const started = await start(ctx, buffer);
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const done = await callback(
				ctx,
				buffer,
				new URLSearchParams({
					error: "access_denied",
					state: buffer.stateOf(started.location),
				}),
			);
			expect(done.outcome.code).not.toBe("connected");
			expect(await storedCredential(ctx)).toBeNull();
			expect(buffer.calls).toEqual([]);
		});
	});

	it("keeps tokens, code, verifier and client secret out of the database in plain text and out of the logs", async () => {
		await withBuffer({}, async (ctx, buffer) => {
			await connect(ctx, buffer);
			const rows = await getDb().query(
				"SELECT encode(secret, 'escape') AS blob FROM provider_credential WHERE workspace_id = $1",
				[ctx.who.workspaceId],
			);
			const blob = z.string().parse(rows.rows[0]?.blob);
			expect(blob).not.toContain("fake-access");
			expect(blob).not.toContain("fake-refresh");
			const token = buffer.calls.find(
				(call) => call.form?.get("grant_type") === "authorization_code",
			);
			const text = logs.join("\n");
			for (const value of [
				"fake-access",
				"fake-refresh",
				token?.form?.get("code") ?? "",
				token?.form?.get("code_verifier") ?? "",
				FAKE_BUFFER_CLIENT_SECRET,
			]) {
				expect(value).not.toBe("");
				expect(text).not.toContain(value);
			}
		});
	});
});

describe("a Buffer sign-in through withBufferCredential", () => {
	const use = (ctx: Ctx, buffer: FakeBuffer, credentialId: string) =>
		withBufferCredential(
			{ env: bufferEnv, keyRing: ctx.keyRing, fetch: buffer.fetch },
			ctx.who.workspaceId,
			credentialId,
			async (_adapter, cred) => BufferSecret.parse(cred.secret),
		);

	const expire = (credentialId: string) =>
		getDb().query(
			"UPDATE provider_credential SET access_expires_at = $2 WHERE id = $1",
			[credentialId, new Date(Date.now() + 60_000)],
		);

	async function connectedCredentialId(ctx: Ctx, buffer: FakeBuffer) {
		await connect(ctx, buffer);
		const active = await getActiveBufferCredential(ctx.who.workspaceId);
		return z.string().parse(active?.id);
	}

	it("stores a new refresh token on each refresh, and two concurrent uses refresh once", async () => {
		await withBuffer({}, async (ctx, buffer) => {
			const credentialId = await connectedCredentialId(ctx, buffer);
			const original = (await storedCredential(ctx))?.secret;

			await expire(credentialId);
			const secrets = await Promise.all([
				users.inRequest(() => use(ctx, buffer, credentialId)),
				users.inRequest(() => use(ctx, buffer, credentialId)),
			]);
			expect(buffer.refreshCount()).toBe(1);
			expect(secrets[0]?.refreshToken).toBe(secrets[1]?.refreshToken);
			expect(secrets[0]?.refreshToken).not.toBe(original?.refreshToken);
			expect((await storedCredential(ctx))?.secret.refreshToken).toBe(
				secrets[0]?.refreshToken,
			);

			await expire(credentialId);
			const second = await use(ctx, buffer, credentialId);
			expect(buffer.refreshCount()).toBe(2);
			expect(second.refreshToken).not.toBe(secrets[0]?.refreshToken);
			expect(buffer.liveRefreshTokens()).toEqual([second.refreshToken]);
			expect(second.organizationId).toBe(ORGANIZATION_1.id);
			expect(logs.join("\n")).not.toContain(second.refreshToken);
		});
	});

	it("a refresh token Buffer refuses (as for a reuse) maps to the reconnect path", async () => {
		await withBuffer({}, async (ctx, buffer) => {
			const credentialId = await connectedCredentialId(ctx, buffer);
			await expire(credentialId);
			await use(ctx, buffer, credentialId);
			// A Buffer that does not know the stored token answers invalid_grant, as it does for a reused one.
			const spent = createFakeBuffer();
			await expire(credentialId);
			await expect(use(ctx, spent, credentialId)).rejects.toBeInstanceOf(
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

describe("Buffer in the provider list", () => {
	it("cannot revoke, can refresh, and is not configured without the keys", () => {
		expect(
			listProviders(bufferEnv).find((p) => p.id === "buffer"),
		).toMatchObject({
			displayName: "Buffer",
			platforms: ["x", "linkedin", "tiktok", "bluesky", "youtube"],
			configured: true,
			revokes: false,
			refreshes: true,
		});
		const bare = {
			...bufferEnv,
			BUFFER_CLIENT_ID: "",
			BUFFER_CLIENT_SECRET: "",
		} as Env;
		expect(listProviders(bare).find((p) => p.id === "buffer")?.configured).toBe(
			false,
		);
	});
});
