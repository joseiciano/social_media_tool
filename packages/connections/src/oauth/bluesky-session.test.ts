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
import { createFakePds, type FakePds } from "../providers/bluesky/fake-pds";
import { BlueskySecret } from "../providers/bluesky/secret";
import { BLUESKY_DID, blueskySecret } from "../providers/bluesky/test-support";
import { createChannel } from "../stores/channel-store";
import { getCredential, upsertCredential } from "../stores/credential-store";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const MINUTE = 60_000;
const TOKEN_URL = "https://bsky.social/oauth/token";
const REVOKE_URL = "https://bsky.social/oauth/revoke";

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
			provider: "bluesky",
			credential: {
				externalAccountId: BLUESKY_DID,
				secret: blueskySecret(),
				accessExpiresAt: new Date(Date.now() + accessExpiresInMs),
				refreshExpiresAt: null,
				scopes: ["atproto", "transition:generic"],
			},
		});
		const channel = await createChannel(alice.workspaceId, {
			profileId: z.string().parse(profile.rows[0]?.id),
			platform: "bluesky",
			externalAccountId: BLUESKY_DID,
			handle: "@ada.bsky.social",
			displayName: "Ada",
			publishVia: "api",
			credentialId: stored.id,
			vendorChannelId: BLUESKY_DID,
		});
		return { credentialId: stored.id, channelId: channel.id };
	});
	return { keyRing, workspaceId: alice.workspaceId, ...ids };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const use = (s: Setup, fake: FakePds) =>
	withChannelCredential(
		{ env, keyRing: s.keyRing, fetch: fake.fetch },
		s.channelId,
		s.workspaceId,
		async (_adapter, cred) => BlueskySecret.parse(cred.secret),
	);

const stored = (s: Setup) =>
	users.inRequest(async () =>
		getCredential({
			keyRing: s.keyRing,
			workspaceId: s.workspaceId,
			credentialId: s.credentialId,
			secretSchema: BlueskySecret,
		}),
	);

const tokenCalls = (fake: FakePds) =>
	fake.calls.filter((call) => call.url === TOKEN_URL);

let logs: string[];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());

describe("a Bluesky session through withChannelCredential", () => {
	it("refreshes once for two calls in a row and stores the new refresh token", async () => {
		const s = await setup(2 * MINUTE);
		const fake = createFakePds();
		await users.inRequest(async () => {
			const first = await use(s, fake);
			const second = await use(s, fake);
			expect(tokenCalls(fake)).toHaveLength(1);
			expect(first.tokenSet.refresh_token).not.toBe(
				blueskySecret().tokenSet.refresh_token,
			);
			expect(second.tokenSet.access_token).toBe(first.tokenSet.access_token);
		});
		const after = await stored(s);
		expect(after.secret.tokenSet.refresh_token).toMatch(/^fake-refresh-/);
		expect(after.accessExpiresAt?.getTime()).toBeGreaterThan(
			Date.now() + 10 * MINUTE,
		);
	});

	it("refreshes once for calls that run at the same time", async () => {
		const s = await setup(2 * MINUTE);
		const fake = createFakePds();
		await users.inRequest(async () => {
			const [a, b, c] = await Promise.all([
				use(s, fake),
				use(s, fake),
				use(s, fake),
			]);
			expect(tokenCalls(fake)).toHaveLength(1);
			expect(b.tokenSet.access_token).toBe(a.tokenSet.access_token);
			expect(c.tokenSet.refresh_token).toBe(a.tokenSet.refresh_token);
		});
	});

	it("does not refresh a token that is far from its end", async () => {
		const s = await setup(60 * MINUTE);
		const fake = createFakePds();
		await users.inRequest(async () => {
			await use(s, fake);
		});
		expect(tokenCalls(fake)).toHaveLength(0);
	});

	it("marks the credential reconnect needed when the server no longer knows the session", async () => {
		const s = await setup(2 * MINUTE);
		const fake = createFakePds(undefined, {
			refreshFailure: { status: 400, error: "invalid_grant" },
		});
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
		expect(logs.join("\n")).not.toContain("refresh-token-value");
	});
});

describe("account deletion cleanup with a Bluesky credential", () => {
	it("posts the revoke to the authorization server and logs it", async () => {
		const s = await setup(60 * MINUTE);
		const fake = createFakePds();
		await cleanupConnections(s.workspaceId, { env, fetch: fake.fetch });
		expect(fake.calls.filter((call) => call.url === REVOKE_URL)).toHaveLength(
			1,
		);
		const line = logs.find((entry) => entry.includes('"revoke_succeeded"'));
		expect(JSON.parse(line ?? "{}")).toMatchObject({
			provider: "bluesky",
			credentialId: s.credentialId,
		});
		expect(logs.join("\n")).not.toContain("access-token-value");
	});
});
