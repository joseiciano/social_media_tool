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
import { cleanupConnections } from "../account-deletion";
import { withChannelCredential } from "../credentials/with-channel-credential";
import { createKeyRing } from "../crypto/key-ring";
import { ReconnectNeededError } from "../errors";
import {
	createFakeGoogle,
	FAKE_CHANNEL_1,
	type FakeGoogle,
	type FakeGoogleOptions,
} from "../providers/youtube/fake-google";
import { REVOKE_URL, TOKEN_URL } from "../providers/youtube/google";
import { YoutubeSecret } from "../providers/youtube/secret";
import {
	YOUTUBE_CHANNEL_ID,
	youtubeSecret,
} from "../providers/youtube/test-support";
import { createChannel } from "../stores/channel-store";
import { getCredential, upsertCredential } from "../stores/credential-store";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const MINUTE = 60_000;

const fakeGoogle = (options: FakeGoogleOptions = {}) =>
	createFakeGoogle({
		refreshTokens: { [youtubeSecret().refreshToken]: FAKE_CHANNEL_1 },
		...options,
	});

async function setup(accessExpiresInMs: number) {
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const alice = await users.create("alice");
	const ids = await users.inRequest(async () => {
		const profile = await getDb().query(
			"SELECT id FROM profile WHERE workspace_id = $1",
			[alice.workspaceId],
		);
		const stored = await upsertCredential({
			keyRing,
			workspaceId: alice.workspaceId,
			provider: "youtube",
			credential: {
				externalAccountId: YOUTUBE_CHANNEL_ID,
				secret: youtubeSecret(),
				accessExpiresAt: new Date(Date.now() + accessExpiresInMs),
				refreshExpiresAt: null,
				scopes: [
					"https://www.googleapis.com/auth/youtube.upload",
					"https://www.googleapis.com/auth/youtube.readonly",
				],
			},
		});
		const channel = await createChannel(alice.workspaceId, {
			profileId: z.string().parse(profile.rows[0]?.id),
			platform: "youtube",
			externalAccountId: YOUTUBE_CHANNEL_ID,
			handle: "@firstchannel",
			displayName: "First Channel",
			publishVia: "api",
			credentialId: stored.id,
			vendorChannelId: YOUTUBE_CHANNEL_ID,
		});
		return { credentialId: stored.id, channelId: channel.id };
	});
	return { keyRing, workspaceId: alice.workspaceId, ...ids };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const use = (s: Setup, fake: FakeGoogle) =>
	withChannelCredential(
		{ env, keyRing: s.keyRing, fetch: fake.fetch },
		s.channelId,
		s.workspaceId,
		async (_adapter, cred) => YoutubeSecret.parse(cred.secret),
	);

const stored = (s: Setup) =>
	users.inRequest(async () =>
		getCredential({
			keyRing: s.keyRing,
			workspaceId: s.workspaceId,
			credentialId: s.credentialId,
			secretSchema: YoutubeSecret,
		}),
	);

const tokenCalls = (fake: FakeGoogle) =>
	fake.calls.filter((call) => call.url === TOKEN_URL);

let logs: string[];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());

describe("a YouTube sign-in through withChannelCredential", () => {
	it("refreshes once for two calls in a row and stores the new access token", async () => {
		const s = await setup(2 * MINUTE);
		const fake = fakeGoogle();
		await users.inRequest(async () => {
			const first = await use(s, fake);
			const second = await use(s, fake);
			expect(tokenCalls(fake)).toHaveLength(1);
			expect(first.accessToken).not.toBe(youtubeSecret().accessToken);
			expect(second.accessToken).toBe(first.accessToken);
		});
		const after = await stored(s);
		expect(after.secret.accessToken).toMatch(/^fake-access-token-/);
		expect(after.secret.refreshToken).toBe(youtubeSecret().refreshToken);
		expect(after.accessExpiresAt?.getTime()).toBeGreaterThan(
			Date.now() + 10 * MINUTE,
		);
	});

	it("refreshes once for calls that run at the same time", async () => {
		const s = await setup(2 * MINUTE);
		const fake = fakeGoogle();
		await users.inRequest(async () => {
			const [a, b, c] = await Promise.all([
				use(s, fake),
				use(s, fake),
				use(s, fake),
			]);
			expect(tokenCalls(fake)).toHaveLength(1);
			expect(b.accessToken).toBe(a.accessToken);
			expect(c.accessToken).toBe(a.accessToken);
		});
	});

	it("does not refresh a token that is far from its end", async () => {
		const s = await setup(60 * MINUTE);
		const fake = fakeGoogle();
		await users.inRequest(async () => {
			await use(s, fake);
		});
		expect(tokenCalls(fake)).toHaveLength(0);
	});

	it("marks the credential reconnect needed when Google answers invalid_grant", async () => {
		const s = await setup(2 * MINUTE);
		const fake = createFakeGoogle();
		await users.inRequest(async () => {
			await expect(use(s, fake)).rejects.toBeInstanceOf(ReconnectNeededError);
			await expect(use(s, fake)).rejects.toBeInstanceOf(ReconnectNeededError);
			const row = await getDb().query<{ status: string }>(
				"SELECT status FROM provider_credential WHERE id = $1",
				[s.credentialId],
			);
			expect(row.rows[0]?.status).toBe("reconnect_needed");
		});
		expect(tokenCalls(fake)).toHaveLength(1);
		expect(logs.join("\n")).not.toContain(youtubeSecret().refreshToken);
	});
});

describe("account deletion cleanup with a YouTube credential", () => {
	it("posts the refresh token to Google's revoke URL and logs it", async () => {
		const s = await setup(60 * MINUTE);
		const fake = fakeGoogle();
		await cleanupConnections(s.workspaceId, { env, fetch: fake.fetch });
		const revokes = fake.calls.filter((call) => call.url === REVOKE_URL);
		expect(revokes).toHaveLength(1);
		expect(revokes[0]?.body?.get("token")).toBe(youtubeSecret().refreshToken);
		expect(fake.liveRefreshTokens()).toEqual([]);
		const line = logs.find((entry) => entry.includes('"revoke_succeeded"'));
		expect(JSON.parse(line ?? "{}")).toMatchObject({
			provider: "youtube",
			credentialId: s.credentialId,
		});
		expect(logs.join("\n")).not.toContain(youtubeSecret().refreshToken);
	});
});
