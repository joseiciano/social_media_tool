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
import { findBufferMatches } from "../buffer/find-buffer-matches";
import { createKeyRing } from "../crypto/key-ring";
import { completeCallback } from "../oauth/complete-callback";
import { startAuthorization } from "../oauth/start-authorization";
import { makeFakeAuthorizationCode } from "../providers/fake/authorization";
import { createChannel, getChannel } from "../stores/channel-store";
import { upsertCredential } from "../stores/credential-store";
import {
	BufferChannelNotFoundError,
	BufferLimitReachedError,
	PublishMethodChangeRefusedError,
} from "../stores/errors";
import { updateChannel } from "./update-channel";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());
const on: Env = { ...env, DEV_ROUTES: "1" };
const off = { ...env, DEV_ROUTES: undefined } as unknown as Env;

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

const deps = (ctx: Ctx, environment: Env = on) => ({
	env: environment,
	keyRing: ctx.keyRing,
});

/** A Fake sign-in for `handle` with three accounts: credential plus channels `handle`, `handle-2`, `handle-3`. */
async function directChannels(ctx: Ctx, who: Person, handle: string) {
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
	const ids = [handle, `${handle}-2`, `${handle}-3`];
	const channels = [];
	for (const id of ids) {
		channels.push(
			await createChannel(who.workspaceId, {
				profileId: who.profileId,
				platform: "fake",
				externalAccountId: id,
				handle: `@${id}`,
				displayName: `Fake ${id}`,
				publishVia: "api",
				credentialId: stored.id,
				vendorChannelId: `fake-channel-${id}`,
			}),
		);
	}
	return { credentialId: stored.id, channels };
}

/** Signs in to Fake Buffer; the credential then lists the channels `handle`, `handle-2`, `handle-3`. Returns its id. */
async function bufferSignIn(ctx: Ctx, who: Person, handle: string) {
	const started = await startAuthorization({
		env: on,
		keyRing: ctx.keyRing,
		session: who,
		provider: "buffer",
		query: new URLSearchParams({
			intent: "connect_buffer",
			profile: who.profileId,
			platform: "fake",
		}),
		requestId: "req",
	});
	if (started.kind !== "redirect") throw new Error("expected a sign-in");
	const state = new URL(started.location).searchParams.get("state") ?? "";
	await completeCallback({
		env: on,
		keyRing: ctx.keyRing,
		session: who,
		provider: "buffer",
		params: new URLSearchParams({
			code: makeFakeAuthorizationCode({ handle, accounts: 1 }),
			state,
		}),
		requestId: "req",
	});
	const row = await getDb().query<{ id: string }>(
		"SELECT id FROM provider_credential WHERE workspace_id = $1 AND provider = 'buffer'",
		[who.workspaceId],
	);
	return z.string().parse(row.rows[0]?.id);
}

const setLimit = (workspaceId: string, channels: number) =>
	getDb().query(
		"UPDATE provider_credential SET plan_limits = $2::jsonb, plan_limits_at = now() WHERE workspace_id = $1 AND provider = 'buffer'",
		[workspaceId, JSON.stringify({ channels })],
	);

const releaseStarts = (credentialId: string) =>
	logs.filter(
		(line) =>
			line.includes('"job_started"') &&
			line.includes(`credential-release-${credentialId}`),
	);

const bufferId = (id: string) => `fake-buffer-channel-${id}`;

describe("updateChannel: API to Buffer", () => {
	it("moves the channel to the Buffer credential, logs the field and keeps a credential another channel uses", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { credentialId, channels } = await directChannels(
				ctx,
				ctx.alice,
				"ada",
			);
			const bufferCredentialId = await bufferSignIn(ctx, ctx.alice, "ada");
			const [first] = channels;
			if (!first) throw new Error("setup");
			const result = await updateChannel({
				workspaceId: ctx.alice.workspaceId,
				channelId: first.id,
				publishVia: "buffer",
				bufferChannelId: bufferId("ada"),
				deps: deps(ctx),
			});
			expect(result).toEqual({ changed: ["publish_via"] });
			const after = await getChannel(ctx.alice.workspaceId, first.id);
			expect(after.publishVia).toBe("buffer");
			expect(after.provider).toBe("buffer");
			expect(after.vendorChannelId).toBe(bufferId("ada"));
			const row = await getDb().query<{ credential_id: string }>(
				"SELECT credential_id FROM channel WHERE id = $1",
				[first.id],
			);
			expect(row.rows[0]?.credential_id).toBe(bufferCredentialId);
			expect(logs.find((line) => line.includes('"channel_changed"'))).toContain(
				'"changedFields":["publish_via"]',
			);
			// Two other channels still use the platform credential.
			expect(releaseStarts(credentialId)).toEqual([]);
		});
	});

	it("starts one release job when the change leaves the platform credential without a channel", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { credentialId, channels } = await directChannels(
				ctx,
				ctx.alice,
				"ada",
			);
			await bufferSignIn(ctx, ctx.alice, "ada");
			for (const [index, channel] of channels.entries()) {
				const id = index === 0 ? "ada" : `ada-${index + 1}`;
				await updateChannel({
					workspaceId: ctx.alice.workspaceId,
					channelId: channel.id,
					publishVia: "buffer",
					bufferChannelId: bufferId(id),
					deps: deps(ctx),
				});
				expect(releaseStarts(credentialId)).toHaveLength(
					index === channels.length - 1 ? 1 : 0,
				);
			}
		});
	});

	it("applies the method and the profile change together", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channels } = await directChannels(ctx, ctx.alice, "ada");
			await bufferSignIn(ctx, ctx.alice, "ada");
			const other = z
				.string()
				.parse(
					(
						await getDb().query(
							"INSERT INTO profile (workspace_id, name, color) VALUES ($1, 'Tech', 'sky') RETURNING id",
							[ctx.alice.workspaceId],
						)
					).rows[0]?.id,
				);
			const [first] = channels;
			if (!first) throw new Error("setup");
			const result = await updateChannel({
				workspaceId: ctx.alice.workspaceId,
				channelId: first.id,
				profileId: other,
				publishVia: "buffer",
				bufferChannelId: bufferId("ada"),
				deps: deps(ctx),
			});
			expect(result.changed.sort()).toEqual(["profile_id", "publish_via"]);
		});
	});

	it("lets one of two concurrent changes pass when only one Buffer channel is free, and changes nothing for the other", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channels } = await directChannels(ctx, ctx.alice, "ada");
			await bufferSignIn(ctx, ctx.alice, "ada");
			await setLimit(ctx.alice.workspaceId, 1);
			const [a, b] = channels;
			if (!a || !b) throw new Error("setup");
			const settled = await Promise.allSettled([
				updateChannel({
					workspaceId: ctx.alice.workspaceId,
					channelId: a.id,
					publishVia: "buffer",
					bufferChannelId: bufferId("ada"),
					deps: deps(ctx),
				}),
				updateChannel({
					workspaceId: ctx.alice.workspaceId,
					channelId: b.id,
					publishVia: "buffer",
					bufferChannelId: bufferId("ada-2"),
					deps: deps(ctx),
				}),
			]);
			expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
			const rejected = settled.filter((s) => s.status === "rejected");
			expect(rejected).toHaveLength(1);
			expect(rejected[0]?.reason).toBeInstanceOf(BufferLimitReachedError);
			const count = await getDb().query<{ n: string }>(
				"SELECT count(*) AS n FROM channel WHERE workspace_id = $1 AND publish_via = 'buffer'",
				[ctx.alice.workspaceId],
			);
			expect(Number(count.rows[0]?.n)).toBe(1);
		});
	}, 30_000);

	it("refuses a Buffer channel that names another account, even with the same handle text", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channels } = await directChannels(ctx, ctx.alice, "ada");
			await bufferSignIn(ctx, ctx.alice, "ada");
			const [first] = channels;
			if (!first) throw new Error("setup");
			for (const bufferChannelId of [bufferId("ada-2"), "nope", undefined]) {
				await expect(
					updateChannel({
						workspaceId: ctx.alice.workspaceId,
						channelId: first.id,
						publishVia: "buffer",
						...(bufferChannelId ? { bufferChannelId } : {}),
						deps: deps(ctx),
					}),
				).rejects.toBeInstanceOf(BufferChannelNotFoundError);
			}
			expect(
				(await getChannel(ctx.alice.workspaceId, first.id)).publishVia,
			).toBe("api");
		});
	});

	it("refuses when the workspace has no Buffer credential", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channels } = await directChannels(ctx, ctx.alice, "ada");
			const [first] = channels;
			if (!first) throw new Error("setup");
			await expect(
				updateChannel({
					workspaceId: ctx.alice.workspaceId,
					channelId: first.id,
					publishVia: "buffer",
					bufferChannelId: bufferId("ada"),
					deps: deps(ctx),
				}),
			).rejects.toBeInstanceOf(BufferChannelNotFoundError);
		});
	});

	it("refuses a method change for a platform that cannot switch, and for fake without DEV_ROUTES", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const keyRing = ctx.keyRing;
			const stored = await upsertCredential({
				keyRing,
				workspaceId: ctx.alice.workspaceId,
				provider: "fake",
				credential: {
					externalAccountId: "tt",
					secret: {
						accessToken: "fake-at-1",
						refreshToken: "fake-rt-x",
						handle: "tt",
						accountCount: 1,
					},
					accessExpiresAt: new Date(Date.now() + 3_600_000),
					refreshExpiresAt: null,
					scopes: [],
				},
			});
			// A tiktok or linkedin channel with a Buffer credential would need its own sign-in rows; the platform check runs first, so a direct row of that platform is enough.
			await getDb().query(
				"UPDATE provider_credential SET provider = 'tiktok' WHERE id = $1",
				[stored.id],
			);
			const channels = [];
			for (const platform of ["tiktok", "linkedin"] as const) {
				const credentialId =
					platform === "tiktok"
						? stored.id
						: (
								await getDb().query<{ id: string }>(
									`INSERT INTO provider_credential (id, workspace_id, provider, external_account_id, secret, secret_key_id)
									VALUES (gen_random_uuid(), $1, 'linkedin', 'li', '\\x00', 'k') RETURNING id`,
									[ctx.alice.workspaceId],
								)
							).rows[0]?.id;
				channels.push(
					await createChannel(ctx.alice.workspaceId, {
						profileId: ctx.alice.profileId,
						platform,
						externalAccountId: `acct-${platform}`,
						handle: `@${platform}`,
						displayName: platform,
						publishVia: "api",
						credentialId: z.string().parse(credentialId),
						vendorChannelId: `v-${platform}`,
					}),
				);
			}
			for (const channel of channels) {
				await expect(
					updateChannel({
						workspaceId: ctx.alice.workspaceId,
						channelId: channel.id,
						publishVia: "buffer",
						bufferChannelId: "anything",
						deps: deps(ctx),
					}),
				).rejects.toBeInstanceOf(PublishMethodChangeRefusedError);
				expect(
					(await getChannel(ctx.alice.workspaceId, channel.id)).publishVia,
				).toBe("api");
			}
			const direct = await directChannels(ctx, ctx.alice, "ada");
			const [fake] = direct.channels;
			if (!fake) throw new Error("setup");
			await expect(
				updateChannel({
					workspaceId: ctx.alice.workspaceId,
					channelId: fake.id,
					publishVia: "buffer",
					bufferChannelId: bufferId("ada"),
					deps: deps(ctx, off),
				}),
			).rejects.toBeInstanceOf(PublishMethodChangeRefusedError);
		});
	});

	it("refuses publishVia api: Buffer to API needs the platform sign-in", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channels } = await directChannels(ctx, ctx.alice, "ada");
			await bufferSignIn(ctx, ctx.alice, "ada");
			const [first] = channels;
			if (!first) throw new Error("setup");
			await updateChannel({
				workspaceId: ctx.alice.workspaceId,
				channelId: first.id,
				publishVia: "buffer",
				bufferChannelId: bufferId("ada"),
				deps: deps(ctx),
			});
			await expect(
				updateChannel({
					workspaceId: ctx.alice.workspaceId,
					channelId: first.id,
					publishVia: "api",
					deps: deps(ctx),
				}),
			).rejects.toBeInstanceOf(PublishMethodChangeRefusedError);
		});
	});

	it("a channel of another workspace is not found and nothing changes", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channels } = await directChannels(ctx, ctx.bob, "bea");
			await bufferSignIn(ctx, ctx.alice, "ada");
			const [first] = channels;
			if (!first) throw new Error("setup");
			await expect(
				updateChannel({
					workspaceId: ctx.alice.workspaceId,
					channelId: first.id,
					publishVia: "buffer",
					bufferChannelId: bufferId("bea"),
					deps: deps(ctx),
				}),
			).rejects.toThrow();
			expect((await getChannel(ctx.bob.workspaceId, first.id)).publishVia).toBe(
				"api",
			);
		});
	});
});

describe("findBufferMatches", () => {
	it("is null without a Buffer credential, then lists only the channel with the same account id", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const { channels } = await directChannels(ctx, ctx.alice, "ada");
			const second = channels[1];
			if (!second) throw new Error("setup");
			expect(
				await findBufferMatches(deps(ctx), ctx.alice.workspaceId, second.id),
			).toBeNull();
			await bufferSignIn(ctx, ctx.alice, "ada");
			const matches = await findBufferMatches(
				deps(ctx),
				ctx.alice.workspaceId,
				second.id,
			);
			expect(matches?.map((m) => m.vendorChannelId)).toEqual([
				bufferId("ada-2"),
			]);
			await expect(
				findBufferMatches(deps(ctx), ctx.bob.workspaceId, second.id),
			).rejects.toThrow();
		});
	});
});
