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
import { updateChannel } from "../channels/update-channel";
import { createKeyRing } from "../crypto/key-ring";
import { makeFakeAuthorizationCode } from "../providers/fake/authorization";
import { createChannel } from "../stores/channel-store";
import { upsertCredential } from "../stores/credential-store";
import { completeCallback } from "./complete-callback";
import { startAuthorization } from "./start-authorization";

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

async function run(
	ctx: Ctx,
	who: Person,
	provider: string,
	query: Record<string, string>,
) {
	return startAuthorization({
		env: on,
		keyRing: ctx.keyRing,
		session: who,
		provider,
		query: new URLSearchParams(query),
		requestId: "req",
	});
}

const finish = (
	ctx: Ctx,
	who: Person,
	provider: string,
	location: string,
	code: string,
) =>
	completeCallback({
		env: on,
		keyRing: ctx.keyRing,
		session: who,
		provider,
		params: new URLSearchParams({
			code,
			state: new URL(location).searchParams.get("state") ?? "",
		}),
		requestId: "req",
	});

/** One Fake account `ada` on Buffer: a direct credential, the channel, a Buffer sign-in, then the switch to Buffer. */
async function bufferChannel(ctx: Ctx, who: Person, accountIndex = 1) {
	const handle = "ada";
	const id = accountIndex === 1 ? handle : `${handle}-${accountIndex}`;
	const stored = await upsertCredential({
		keyRing: ctx.keyRing,
		workspaceId: who.workspaceId,
		provider: "fake",
		credential: {
			externalAccountId: handle,
			secret: {
				accessToken: "fake-at-1",
				refreshToken: `fake-rt-${crypto.randomUUID()}`,
				handle,
				accountCount: 3,
			},
			accessExpiresAt: new Date(Date.now() + 3_600_000),
			refreshExpiresAt: null,
			scopes: ["fake.read"],
		},
	});
	const channel = await createChannel(who.workspaceId, {
		profileId: who.profileId,
		platform: "fake",
		externalAccountId: id,
		handle: `@${id}`,
		displayName: `Fake ${id}`,
		publishVia: "api",
		credentialId: stored.id,
		vendorChannelId: `fake-channel-${id}`,
	});
	const started = await run(ctx, who, "buffer", {
		intent: "connect_buffer",
		profile: who.profileId,
		platform: "fake",
	});
	if (started.kind !== "redirect") throw new Error("expected a sign-in");
	await finish(
		ctx,
		who,
		"buffer",
		started.location,
		makeFakeAuthorizationCode({ handle, accounts: 1 }),
	);
	await updateChannel({
		workspaceId: who.workspaceId,
		channelId: channel.id,
		publishVia: "buffer",
		bufferChannelId: `fake-buffer-channel-${id}`,
		deps: { env: on, keyRing: ctx.keyRing },
	});
	// Moving the channel to Buffer frees the Fake credential, and its release job deletes the row in the
	// background. Wait for that, or the job deletes the row a later sign-in as `ada` stores again.
	await vi.waitFor(
		async () => {
			const left = await getDb().query(
				"SELECT 1 FROM provider_credential WHERE id = $1",
				[stored.id],
			);
			expect(left.rows).toHaveLength(0);
		},
		{ timeout: 10_000, interval: 50 },
	);
	const buffer = await getDb().query<{ credential_id: string }>(
		"SELECT credential_id FROM channel WHERE id = $1",
		[channel.id],
	);
	return {
		channel,
		fakeCredentialId: stored.id,
		bufferCredentialId: z.string().parse(buffer.rows[0]?.credential_id),
	};
}

const rowOf = async (channelId: string) =>
	(
		await getDb().query<{
			publish_via: string;
			credential_id: string;
			vendor_channel_id: string;
			profile_id: string;
		}>(
			"SELECT publish_via, credential_id, vendor_channel_id, profile_id FROM channel WHERE id = $1",
			[channelId],
		)
	).rows[0];

async function newProfile(workspaceId: string) {
	return z
		.string()
		.parse(
			(
				await getDb().query(
					"INSERT INTO profile (workspace_id, name, color) VALUES ($1, 'Tech', 'sky') RETURNING id",
					[workspaceId],
				)
			).rows[0]?.id,
		);
}

describe("switch_to_api", () => {
	it("a matching account applies the method and the staged profile in one change and releases the Buffer credential", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channel, bufferCredentialId } = await bufferChannel(
				ctx,
				ctx.alice,
				2,
			);
			const tech = await newProfile(ctx.alice.workspaceId);
			logs = [];
			const started = await run(ctx, ctx.alice, "fake", {
				intent: "switch_to_api",
				channel: channel.id,
				staged: JSON.stringify({ profileId: tech }),
			});
			if (started.kind !== "redirect") throw new Error("expected a sign-in");
			// Nothing changes before the sign-in returns.
			expect((await rowOf(channel.id))?.publish_via).toBe("buffer");
			const stored = await getDb().query<{ staged_changes: unknown }>(
				"SELECT staged_changes FROM oauth_attempt WHERE workspace_id = $1 AND intent = 'switch_to_api'",
				[ctx.alice.workspaceId],
			);
			expect(stored.rows[0]?.staged_changes).toEqual({ profileId: tech });

			// A sign-in as `ada` can post as ada, ada-2 and ada-3: it includes this channel's account.
			const done = await finish(
				ctx,
				ctx.alice,
				"fake",
				started.location,
				makeFakeAuthorizationCode({ handle: "ada", accounts: 3 }),
			);
			expect(done.outcome).toMatchObject({
				code: "switched_to_api",
				channelId: channel.id,
			});
			expect(done.location).toBe(
				`/channels?result=switched_to_api&provider=fake&channel=${channel.id}`,
			);
			const after = await rowOf(channel.id);
			expect(after).toMatchObject({
				publish_via: "api",
				vendor_channel_id: "fake-channel-ada-2",
				profile_id: tech,
			});
			expect(after?.credential_id).not.toBe(bufferCredentialId);
			const used = await getDb().query<{ provider: string }>(
				"SELECT provider FROM provider_credential WHERE id = $1",
				[after?.credential_id],
			);
			expect(used.rows[0]?.provider).toBe("fake");
			expect(logs.find((line) => line.includes('"channel_changed"'))).toContain(
				'"changedFields":["publish_via","profile_id"]',
			);
			expect(
				logs.filter(
					(line) =>
						line.includes('"job_started"') &&
						line.includes(`credential-release-${bufferCredentialId}`),
				),
			).toHaveLength(1);
			// The attempt is spent: the same state does nothing a second time.
			const again = await finish(
				ctx,
				ctx.alice,
				"fake",
				started.location,
				makeFakeAuthorizationCode({ handle: "ada", accounts: 3 }),
			);
			expect(again.outcome.code).toBe("expired");
		});
	}, 30_000);

	it("starts the expiry check for the stored credential's version", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channel } = await bufferChannel(ctx, ctx.alice);
			logs = [];
			const started = await run(ctx, ctx.alice, "fake", {
				intent: "switch_to_api",
				channel: channel.id,
			});
			if (started.kind !== "redirect") throw new Error("expected a sign-in");
			const done = await finish(
				ctx,
				ctx.alice,
				"fake",
				started.location,
				makeFakeAuthorizationCode({
					handle: "ada",
					accounts: 1,
					refreshDays: 60,
				}),
			);
			expect(done.outcome.code).toBe("switched_to_api");
			const credentialId = z
				.string()
				.parse((await rowOf(channel.id))?.credential_id);
			const version = z
				.number()
				.parse(
					(
						await getDb().query<{ version: number }>(
							"SELECT version FROM provider_credential WHERE id = $1",
							[credentialId],
						)
					).rows[0]?.version,
				);
			const lines = logs.filter(
				(line) =>
					line.includes('"job_started"') &&
					line.includes('"type":"credential-expiry"'),
			);
			expect(lines).toHaveLength(1);
			expect(lines[0]).toContain(
				`credential-expiry-${credentialId}-v${version}`,
			);
		});
	}, 30_000);

	it("a different account changes nothing and drops the new authorization", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channel, bufferCredentialId } = await bufferChannel(
				ctx,
				ctx.alice,
			);
			const before = await rowOf(channel.id);
			logs = [];
			const started = await run(ctx, ctx.alice, "fake", {
				intent: "switch_to_api",
				channel: channel.id,
			});
			if (started.kind !== "redirect") throw new Error("expected a sign-in");
			const done = await finish(
				ctx,
				ctx.alice,
				"fake",
				started.location,
				makeFakeAuthorizationCode({ handle: "eve", accounts: 1 }),
			);
			expect(done.outcome).toMatchObject({
				code: "wrong_account",
				channelId: channel.id,
			});
			expect(await rowOf(channel.id)).toEqual(before);
			expect(before?.credential_id).toBe(bufferCredentialId);
			expect(logs.join("\n")).not.toContain('"channel_changed"');
			expect(
				logs.find((line) => line.includes('"reason":"wrong_account"')),
			).toBeDefined();
		});
	}, 30_000);

	it("a staged profile that vanished before the return changes nothing", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channel } = await bufferChannel(ctx, ctx.alice);
			const tech = await newProfile(ctx.alice.workspaceId);
			const before = await rowOf(channel.id);
			const started = await run(ctx, ctx.alice, "fake", {
				intent: "switch_to_api",
				channel: channel.id,
				staged: JSON.stringify({ profileId: tech }),
			});
			if (started.kind !== "redirect") throw new Error("expected a sign-in");
			await getDb().query("DELETE FROM profile WHERE id = $1", [tech]);
			const done = await finish(
				ctx,
				ctx.alice,
				"fake",
				started.location,
				makeFakeAuthorizationCode({ handle: "ada", accounts: 1 }),
			);
			expect(done.outcome.code).toBe("invalid_request");
			expect(await rowOf(channel.id)).toEqual(before);
		});
	}, 30_000);

	it("refuses to start for a channel that is not on Buffer, another workspace's channel, a foreign staged profile and bad staged input", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channel } = await bufferChannel(ctx, ctx.alice);
			const bobs = await bufferChannel(ctx, ctx.bob);
			const direct = await createChannel(ctx.alice.workspaceId, {
				profileId: ctx.alice.profileId,
				platform: "fake",
				externalAccountId: "ada-3",
				handle: "@ada-3",
				displayName: "Fake ada-3",
				publishVia: "api",
				credentialId: (
					await upsertCredential({
						keyRing: ctx.keyRing,
						workspaceId: ctx.alice.workspaceId,
						provider: "fake",
						credential: {
							externalAccountId: "ada",
							secret: {
								accessToken: "a",
								refreshToken: "r",
								handle: "ada",
								accountCount: 3,
							},
							accessExpiresAt: null,
							refreshExpiresAt: null,
							scopes: [],
						},
					})
				).id,
				vendorChannelId: "fake-channel-ada-3",
			});
			const bobsProfile = await newProfile(ctx.bob.workspaceId);
			const attempts: Record<string, string>[] = [
				{ intent: "switch_to_api", channel: direct.id },
				{ intent: "switch_to_api", channel: bobs.channel.id },
				{ intent: "switch_to_api" },
				{
					intent: "switch_to_api",
					channel: channel.id,
					staged: JSON.stringify({ profileId: bobsProfile }),
				},
				{
					intent: "switch_to_api",
					channel: channel.id,
					staged: JSON.stringify({ publishVia: "api" }),
				},
				{ intent: "switch_to_api", channel: channel.id, staged: "{" },
				{ intent: "connect", channel: channel.id, staged: "{}" },
			];
			for (const query of attempts) {
				const started = await run(ctx, ctx.alice, "fake", query);
				expect(started).toMatchObject({
					kind: "result",
					outcome: { code: "invalid_request" },
				});
			}
			const started = await run(ctx, ctx.alice, "buffer", {
				intent: "switch_to_api",
				channel: channel.id,
			});
			expect(started).toMatchObject({ kind: "result" });
			const count = await getDb().query<{ n: string }>(
				"SELECT count(*) AS n FROM oauth_attempt WHERE workspace_id = $1 AND intent = 'switch_to_api'",
				[ctx.alice.workspaceId],
			);
			expect(Number(count.rows[0]?.n)).toBe(0);
		});
	}, 30_000);
});
