import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { startJob } from "@app/jobs";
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
import { cleanupConnections, summarizeConnections } from "../account-deletion";
import { disconnectChannel } from "../channels/disconnect-channel";
import {
	expiresWithinWarning,
	signInExpiresAt,
} from "../credentials/sign-in-expiry";
import { withChannelCredential } from "../credentials/with-channel-credential";
import { createKeyRing } from "../crypto/key-ring";
import { ReconnectNeededError } from "../errors";
import { credentialReleaseJobId } from "../jobs/credential-release";
import {
	createFakeLinkedin,
	FAKE_EXPIRES_IN,
	FAKE_MEMBER_1,
	FAKE_MEMBER_2,
	type FakeLinkedin,
	type FakeMember,
} from "../providers/linkedin/fake-linkedin";
import { LinkedinSecret } from "../providers/linkedin/secret";
import { listProviders } from "../registry";
import { listChannelHealth, listChannels } from "../stores/channel-store";
import { getCredential } from "../stores/credential-store";
import { hashState } from "./attempt-store";
import { completeCallback } from "./complete-callback";
import { startAuthorization } from "./start-authorization";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const DAY = 24 * 60 * 60 * 1000;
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

function start(ctx: Ctx, linkedin: FakeLinkedin) {
	return startAuthorization({
		env,
		keyRing: ctx.keyRing,
		session: ctx.who,
		provider: "linkedin",
		query: new URLSearchParams({
			intent: "connect",
			profile: ctx.who.profileId,
			platform: "linkedin",
		}),
		requestId: "req-li",
		fetch: linkedin.fetch,
	});
}

function callback(ctx: Ctx, linkedin: FakeLinkedin, params: URLSearchParams) {
	return completeCallback({
		env,
		keyRing: ctx.keyRing,
		session: ctx.who,
		provider: "linkedin",
		params,
		requestId: "req-li",
		fetch: linkedin.fetch,
	});
}

/** One full sign-in: start, the member signs in at LinkedIn, the callback runs. */
async function connect(ctx: Ctx, linkedin: FakeLinkedin, member: FakeMember) {
	const started = await start(ctx, linkedin);
	if (started.kind !== "redirect") throw new Error("expected a redirect");
	const params = linkedin.approve(member);
	params.set("state", linkedin.stateOf(started.location));
	return { started, done: await callback(ctx, linkedin, params) };
}

async function connected(ctx: Ctx, linkedin = createFakeLinkedin()) {
	await connect(ctx, linkedin, FAKE_MEMBER_1);
	const [channel] = await listChannels(ctx.who.workspaceId);
	if (!channel) throw new Error("expected a channel");
	const row = await getDb().query<{ credential_id: string }>(
		"SELECT credential_id FROM channel WHERE id = $1",
		[channel.id],
	);
	return {
		linkedin,
		channel,
		credentialId: z.string().parse(row.rows[0]?.credential_id),
	};
}

const setExpiry = (credentialId: string, endsInMs: number) =>
	getDb().query(
		"UPDATE provider_credential SET access_expires_at = $2 WHERE id = $1",
		[credentialId, new Date(Date.now() + endsInMs)],
	);

describe("connect LinkedIn through the app", () => {
	it("start stores the attempt under the state in the LinkedIn URL and sends the user to LinkedIn", async () => {
		const ctx = await setup();
		const linkedin = createFakeLinkedin();
		await users.inRequest(async () => {
			const started = await start(ctx, linkedin);
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const url = new URL(started.location);
			expect(url.origin + url.pathname).toBe(
				"https://www.linkedin.com/oauth/v2/authorization",
			);
			expect(url.searchParams.get("redirect_uri")).toBe(
				`${env.BETTER_AUTH_URL}/connect/linkedin/callback`,
			);
			expect(url.searchParams.get("scope")).toBe(
				"openid profile w_member_social",
			);
			const state = linkedin.stateOf(started.location);
			const rows = await getDb().query(
				"SELECT state_hash, provider, platform, intent FROM oauth_attempt WHERE workspace_id = $1",
				[ctx.who.workspaceId],
			);
			expect(rows.rows).toEqual([
				{
					state_hash: await hashState(state),
					provider: "linkedin",
					platform: "linkedin",
					intent: "connect",
				},
			]);
			expect(linkedin.calls).toEqual([]);
		});
	});

	it("the callback creates a channel named from the member's name, with a 60-day sign-in and no refresh", async () => {
		const ctx = await setup();
		const linkedin = createFakeLinkedin();
		await users.inRequest(async () => {
			const { done } = await connect(ctx, linkedin, FAKE_MEMBER_1);
			expect(done.location).toBe(
				"/channels?result=connected&provider=linkedin",
			);
			const channels = await listChannels(ctx.who.workspaceId);
			expect(channels).toHaveLength(1);
			expect(channels[0]).toMatchObject({
				platform: "linkedin",
				provider: "linkedin",
				vendorChannelId: FAKE_MEMBER_1.sub,
				handle: "First Member",
				displayName: "First Member",
				publishVia: "api",
				profileId: ctx.who.profileId,
				status: "active",
			});
			const [health] = await listChannelHealth(ctx.who.workspaceId);
			expect(health?.refreshExpiresAt).toBeNull();
			const lifetime = (health?.accessExpiresAt?.getTime() ?? 0) - Date.now();
			expect(lifetime).toBeGreaterThan(FAKE_EXPIRES_IN * 1000 - 60_000);
			expect(lifetime).toBeLessThan(FAKE_EXPIRES_IN * 1000 + 60_000);
			expect(lifetime).toBeGreaterThan(59 * DAY);
		});
	});

	it("keeps the access token out of the database in plain text and out of the logs", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await connect(ctx, createFakeLinkedin(), FAKE_MEMBER_1);
			const rows = await getDb().query(
				"SELECT encode(secret, 'escape') AS blob FROM provider_credential WHERE workspace_id = $1",
				[ctx.who.workspaceId],
			);
			expect(z.string().parse(rows.rows[0]?.blob)).not.toContain("fake-access");
			expect(logs.join("\n")).not.toContain("fake-access");
		});
	});

	it("a second member adds a second channel with its own credential", async () => {
		const ctx = await setup();
		const linkedin = createFakeLinkedin();
		await users.inRequest(async () => {
			await connect(ctx, linkedin, FAKE_MEMBER_1);
			const second = await connect(ctx, linkedin, FAKE_MEMBER_2);
			expect(second.done.outcome.code).toBe("connected");
			const channels = await listChannels(ctx.who.workspaceId);
			expect(channels.map((c) => c.vendorChannelId).sort()).toEqual([
				FAKE_MEMBER_1.sub,
				FAKE_MEMBER_2.sub,
			]);
		});
	});

	it("a sign-in without the posting scope creates nothing", async () => {
		const ctx = await setup();
		const linkedin = createFakeLinkedin({ scope: "openid,profile" });
		await users.inRequest(async () => {
			const { done } = await connect(ctx, linkedin, FAKE_MEMBER_1);
			expect(done.location).toBe("/channels?result=failed&provider=linkedin");
			expect(await listChannels(ctx.who.workspaceId)).toHaveLength(0);
		});
	});

	it("a cancelled sign-in creates nothing and calls LinkedIn never", async () => {
		const ctx = await setup();
		const linkedin = createFakeLinkedin();
		await users.inRequest(async () => {
			const started = await start(ctx, linkedin);
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const done = await callback(
				ctx,
				linkedin,
				new URLSearchParams({
					error: "user_cancelled_login",
					state: linkedin.stateOf(started.location),
				}),
			);
			expect(done.outcome.code).toBe("cancelled");
			expect(await listChannels(ctx.who.workspaceId)).toHaveLength(0);
			expect(linkedin.calls).toEqual([]);
		});
	});

	it("a callback with an unknown state is expired and calls LinkedIn never", async () => {
		const ctx = await setup();
		const linkedin = createFakeLinkedin();
		await users.inRequest(async () => {
			const done = await callback(
				ctx,
				linkedin,
				new URLSearchParams({ code: "c", state: "unknown-state" }),
			);
			expect(done.outcome.code).toBe("expired");
			expect(linkedin.calls).toEqual([]);
		});
	});
});

describe("a LinkedIn sign-in that ends", () => {
	it("is no warning far from its end and a warning with the end date 6 days before it", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { credentialId } = await connected(ctx);
			const canRefresh =
				listProviders(env).find((p) => p.id === "linkedin")?.refreshes ?? true;
			const endsAt = async () => {
				const [health] = await listChannelHealth(ctx.who.workspaceId);
				return signInExpiresAt({
					accessExpiresAt: health?.accessExpiresAt ?? null,
					refreshExpiresAt: health?.refreshExpiresAt ?? null,
					canRefresh,
				});
			};
			expect(canRefresh).toBe(false);
			const far = await endsAt();
			expect((far?.getTime() ?? 0) - Date.now()).toBeGreaterThan(50 * DAY);
			expect(expiresWithinWarning(far, new Date())).toBe(false);
			await setExpiry(credentialId, 6 * DAY);
			const near = await endsAt();
			expect(near).not.toBeNull();
			expect(expiresWithinWarning(near, new Date())).toBe(true);
			expect((near?.getTime() ?? 0) - Date.now()).toBeLessThanOrEqual(6 * DAY);
		});
	});

	it("an expired credential is marked reconnect_needed with no vendor call", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channel, credentialId, linkedin } = await connected(ctx);
			const before = linkedin.calls.length;
			await setExpiry(credentialId, -60_000);
			const use = () =>
				withChannelCredential(
					{ env, keyRing: ctx.keyRing, fetch: linkedin.fetch },
					channel.id,
					ctx.who.workspaceId,
					async () => "used",
				);
			await expect(use()).rejects.toBeInstanceOf(ReconnectNeededError);
			await expect(use()).rejects.toBeInstanceOf(ReconnectNeededError);
			expect(linkedin.calls).toHaveLength(before);
			const row = await getDb().query<{ status: string }>(
				"SELECT status FROM provider_credential WHERE id = $1",
				[credentialId],
			);
			expect(row.rows[0]?.status).toBe("reconnect_needed");
		});
	});

	it("a token far from its end is used as it is, with no vendor call", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channel, linkedin } = await connected(ctx);
			const before = linkedin.calls.length;
			const secret = await withChannelCredential(
				{ env, keyRing: ctx.keyRing, fetch: linkedin.fetch },
				channel.id,
				ctx.who.workspaceId,
				async (_adapter, cred) => LinkedinSecret.parse(cred.secret),
			);
			expect(secret.accessToken).toMatch(/^fake-access-token-/);
			expect(linkedin.calls).toHaveLength(before);
		});
	});
});

describe("disconnect and account deletion for LinkedIn", () => {
	it("the providers listing says LinkedIn does not revoke", () => {
		expect(listProviders(env).find((p) => p.id === "linkedin")).toMatchObject({
			revokes: false,
			refreshes: false,
		});
	});

	it("disconnecting deletes the credential and makes no vendor call", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channel, credentialId, linkedin } = await connected(ctx);
			const fetchSpy = vi.spyOn(globalThis, "fetch");
			const callsBefore = linkedin.calls.length;
			await disconnectChannel({
				workspaceId: ctx.who.workspaceId,
				channelId: channel.id,
			});
			const id = credentialReleaseJobId(credentialId, Date.now() + 1);
			await using instance = await introspectWorkflowInstance(workflow, id);
			await instance.modify(async (m) => {
				await m.disableSleeps();
				await m.disableRetryDelays();
			});
			await startJob(
				"credential-release",
				{ workspaceId: ctx.who.workspaceId, credentialId },
				{ id },
			);
			await instance.waitForStatus("complete");
			await vi.waitFor(async () => {
				const rows = await getDb().query(
					"SELECT 1 FROM provider_credential WHERE id = $1",
					[credentialId],
				);
				expect(rows.rows).toHaveLength(0);
			});
			expect(await listChannels(ctx.who.workspaceId)).toHaveLength(0);
			expect(linkedin.calls).toHaveLength(callsBefore);
			expect(
				fetchSpy.mock.calls.filter((call) =>
					String(call[0]).includes("linkedin"),
				),
			).toEqual([]);
			expect(logs.join("\n")).not.toContain("revoke_succeeded");
			await expect(
				getCredential({
					keyRing: ctx.keyRing,
					workspaceId: ctx.who.workspaceId,
					credentialId,
					secretSchema: LinkedinSecret,
				}),
			).rejects.toThrow();
		});
	});

	it("the account-deletion summary says LinkedIn has no way for us to remove our access", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await connected(ctx);
			expect(await summarizeConnections(ctx.who.workspaceId, { env })).toEqual([
				"LinkedIn has no way for us to remove our access. Remove the app in its settings if you want it gone before the sign-in expires.",
			]);
		});
	});

	it("account deletion cleanup makes no LinkedIn call", async () => {
		const ctx = await setup();
		const { linkedin } = await users.inRequest(() => connected(ctx));
		const before = linkedin.calls.length;
		await cleanupConnections(ctx.who.workspaceId, {
			env,
			fetch: linkedin.fetch,
		});
		expect(linkedin.calls).toHaveLength(before);
	});
});
