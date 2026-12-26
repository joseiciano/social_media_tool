import { env } from "cloudflare:workers";
import { getDb, withTransaction } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { chooseAccounts } from "../channels/choose-accounts";
import { chooseOrganization } from "../channels/choose-organization";
import { createKeyRing } from "../crypto/key-ring";
import { completeCallback } from "../oauth/complete-callback";
import { startAuthorization } from "../oauth/start-authorization";
import { makeFakeAuthorizationCode } from "../providers/fake/authorization";
import { listFakeCalls } from "../providers/fake/calls";
import { setFakeFaults } from "../providers/fake/faults";
import { fakeBufferAdapter } from "../providers/fake-buffer/adapter";
import { getAdapter, listProviders, UnknownProviderError } from "../registry";
import { getChoice } from "../stores/account-choice-store";
import { listChannels } from "../stores/channel-store";
import {
	getActiveBufferCredential,
	getCredential,
	writePlanLimits,
} from "../stores/credential-store";
import { BufferLimitReachedError } from "../stores/errors";
import { getBufferChannels } from "./get-buffer-channels";
import {
	getBufferUsage,
	PLAN_LIMITS_TTL_MS,
	readPlanLimits,
} from "./plan-limits";
import { bufferSwitchPlatforms } from "./switch-platforms";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const on: Env = { ...env, DEV_ROUTES: "1" };
const off = { ...env, DEV_ROUTES: undefined } as unknown as Env;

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

const deps = (ctx: Ctx, now?: () => Date) => ({
	env: on,
	keyRing: ctx.keyRing,
	...(now ? { now } : {}),
});

/** Buffer sign-in through the real start and callback with `organizations` Fake Buffer organizations. */
async function signInToBuffer(
	ctx: Ctx,
	who: Person,
	handle: string,
	organizations: number,
	platform = "fake",
) {
	const started = await startAuthorization({
		env: on,
		keyRing: ctx.keyRing,
		session: who,
		provider: "buffer",
		query: new URLSearchParams({
			intent: "connect_buffer",
			profile: who.profileId,
			platform,
		}),
		requestId: "req",
	});
	// With an active Buffer credential the start skips the sign-in and answers with the outcome.
	if (started.kind === "result") return started;
	const state = new URL(started.location).searchParams.get("state") ?? "";
	return completeCallback({
		env: on,
		keyRing: ctx.keyRing,
		session: who,
		provider: "buffer",
		params: new URLSearchParams({
			code: makeFakeAuthorizationCode({ handle, accounts: organizations }),
			state,
		}),
		requestId: "req",
	});
}

function choiceIdOf(result: { outcome: { choiceId?: string } }): string {
	return z.string().parse(result.outcome.choiceId);
}

const bufferCalls = async (credentialId: string, call: string) =>
	(await listFakeCalls(on, credentialId)).filter((c) => c.call === call);

describe("fake Buffer adapter registration", () => {
	it("is replaced by the real Buffer adapter without DEV_ROUTES=1", () => {
		expect(getAdapter("buffer", on)).toBe(fakeBufferAdapter);
		expect(getAdapter("buffer", off)).not.toBe(fakeBufferAdapter);
		expect(listProviders(off).filter((p) => p.id === "buffer")).toHaveLength(1);
		expect(listProviders(on).filter((p) => p.id === "buffer")).toHaveLength(1);
		expect(() => getAdapter("nope", off)).toThrow(UnknownProviderError);
	});

	it("does not start a Buffer sign-in when the dev flag is off", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const result = await startAuthorization({
				env: off,
				keyRing: ctx.keyRing,
				session: ctx.alice,
				provider: "buffer",
				query: new URLSearchParams({
					intent: "connect_buffer",
					profile: ctx.alice.profileId,
					platform: "fake",
				}),
				requestId: "req",
			});
			expect(result).toMatchObject({
				kind: "result",
				location: "/channels?result=not_configured&provider=buffer",
			});
		});
	});

	it("lists fake as a switch platform only with DEV_ROUTES=1", () => {
		expect(bufferSwitchPlatforms(on)).toEqual([
			"x",
			"youtube",
			"bluesky",
			"fake",
		]);
		expect(bufferSwitchPlatforms(off)).toEqual(["x", "youtube", "bluesky"]);
	});
});

describe("connect_buffer", () => {
	it("refuses a plain connect at Buffer and connect_buffer at another provider", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			for (const [provider, intent] of [
				["buffer", "connect"],
				["fake", "connect_buffer"],
			] as const) {
				const result = await startAuthorization({
					env: on,
					keyRing: ctx.keyRing,
					session: ctx.alice,
					provider,
					query: new URLSearchParams({
						intent,
						profile: ctx.alice.profileId,
						platform: "fake",
					}),
					requestId: "req",
				});
				expect(result).toMatchObject({
					kind: "result",
					outcome: { code: "invalid_request" },
				});
			}
		});
	});

	it("with one organization stores the credential and offers the channels to pick", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const done = await signInToBuffer(ctx, ctx.alice, "ada", 1);
			expect(done.outcome.code).toBe("choose_accounts");
			const choice = await getChoice(
				ctx.alice.workspaceId,
				ctx.alice.userId,
				choiceIdOf(done),
			);
			expect(choice?.candidates.map((c) => c.externalAccountId)).toEqual([
				"ada",
				"ada-2",
				"ada-3",
			]);
			expect(choice?.candidates.every((c) => c.platform === "fake")).toBe(true);
			const credential = await getActiveBufferCredential(ctx.alice.workspaceId);
			expect(credential).not.toBeNull();
			// The sign-in schedules the release of a credential nothing uses, like every intent.
			expect(await listChannels(ctx.alice.workspaceId)).toEqual([]);
		});
	});

	it("makes Buffer channels whose external id is the serviceId and vendor id the Buffer channel id", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const done = await signInToBuffer(ctx, ctx.alice, "ada", 1);
			const channels = await chooseAccounts({
				workspaceId: ctx.alice.workspaceId,
				userId: ctx.alice.userId,
				choiceId: choiceIdOf(done),
				vendorChannelIds: ["fake-buffer-channel-ada-2"],
			});
			expect(channels).toHaveLength(1);
			expect(channels[0]).toMatchObject({
				publishVia: "buffer",
				provider: "buffer",
				platform: "fake",
				handle: "@ada-2",
				vendorChannelId: "fake-buffer-channel-ada-2",
			});
			const row = await getDb().query(
				"SELECT external_account_id FROM channel WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			expect(row.rows).toEqual([{ external_account_id: "ada-2" }]);
		});
	});

	it("skips the Buffer sign-in when the workspace has an active Buffer credential", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await signInToBuffer(ctx, ctx.alice, "ada", 1);
			const again = await startAuthorization({
				env: on,
				keyRing: ctx.keyRing,
				session: ctx.alice,
				provider: "buffer",
				query: new URLSearchParams({
					intent: "connect_buffer",
					profile: ctx.alice.profileId,
					platform: "fake",
				}),
				requestId: "req",
			});
			expect(again.kind).toBe("result");
			if (again.kind !== "result") return;
			expect(again.outcome.code).toBe("choose_accounts");
			expect(again.location).toMatch(/^\/channels\?choice=[0-9a-f-]{36}$/);
			const attempts = await getDb().query(
				"SELECT count(*)::int AS n FROM oauth_attempt WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			expect(attempts.rows[0]?.n).toBe(0);
		});
	});

	it("leaves out channels that are already connected", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const first = await signInToBuffer(ctx, ctx.alice, "ada", 1);
			await chooseAccounts({
				workspaceId: ctx.alice.workspaceId,
				userId: ctx.alice.userId,
				choiceId: choiceIdOf(first),
				vendorChannelIds: ["fake-buffer-channel-ada"],
			});
			const second = await signInToBuffer(ctx, ctx.alice, "ada", 1);
			const choice = await getChoice(
				ctx.alice.workspaceId,
				ctx.alice.userId,
				choiceIdOf(second),
			);
			expect(choice?.candidates.map((c) => c.externalAccountId)).toEqual([
				"ada-2",
				"ada-3",
			]);
		});
	});
});

describe("organization choice", () => {
	it("makes the user choose one of two organizations, and selectOrganization saves it", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const done = await signInToBuffer(ctx, ctx.alice, "ada", 2);
			const orgChoice = await getChoice(
				ctx.alice.workspaceId,
				ctx.alice.userId,
				choiceIdOf(done),
			);
			expect(orgChoice?.candidates.map((c) => c.platform)).toEqual([
				null,
				null,
			]);
			expect(orgChoice?.candidates.map((c) => c.vendorChannelId)).toEqual([
				"ada-org-1",
				"ada-org-2",
			]);
			// Channels cannot be added before an organization is chosen.
			await expect(
				chooseAccounts({
					workspaceId: ctx.alice.workspaceId,
					userId: ctx.alice.userId,
					choiceId: choiceIdOf(done),
					vendorChannelIds: ["ada-org-2"],
				}),
			).rejects.toThrow();

			const picked = await chooseOrganization({
				deps: deps(ctx),
				workspaceId: ctx.alice.workspaceId,
				userId: ctx.alice.userId,
				choiceId: choiceIdOf(done),
				organizationId: "ada-org-2",
			});
			expect(picked.code).toBeNull();
			const next = await getChoice(
				ctx.alice.workspaceId,
				ctx.alice.userId,
				z.string().parse(picked.choiceId),
			);
			expect(next?.candidates.map((c) => c.externalAccountId)).toEqual([
				"ada-o2-1",
				"ada-o2-2",
				"ada-o2-3",
			]);
			const credential = await getActiveBufferCredential(ctx.alice.workspaceId);
			const stored = await getCredential({
				keyRing: ctx.keyRing,
				workspaceId: ctx.alice.workspaceId,
				credentialId: z.string().parse(credential?.id),
				secretSchema: getAdapter("buffer", on).secretSchema,
			});
			expect(stored.secret).toMatchObject({ organizationId: "ada-org-2" });
			// The organization pick is used up.
			expect(
				await getChoice(
					ctx.alice.workspaceId,
					ctx.alice.userId,
					choiceIdOf(done),
				),
			).toBeNull();
		});
	});

	it("starts the expiry check for the version the organization pick writes", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const done = await signInToBuffer(ctx, ctx.alice, "ada", 2);
			const credentialId = z
				.string()
				.parse((await getActiveBufferCredential(ctx.alice.workspaceId))?.id);
			await getDb().query(
				"UPDATE provider_credential SET refresh_expires_at = now() + interval '60 days' WHERE id = $1",
				[credentialId],
			);
			const logs: string[] = [];
			const spy = vi
				.spyOn(console, "log")
				.mockImplementation((line: unknown) => {
					logs.push(String(line));
				});
			try {
				await chooseOrganization({
					deps: deps(ctx),
					workspaceId: ctx.alice.workspaceId,
					userId: ctx.alice.userId,
					choiceId: choiceIdOf(done),
					organizationId: "ada-org-2",
				});
			} finally {
				spy.mockRestore();
			}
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
	});

	it("saves the organization under the credential's row lock", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const done = await signInToBuffer(ctx, ctx.alice, "ada", 2);
			const credentialId = z
				.string()
				.parse((await getActiveBufferCredential(ctx.alice.workspaceId))?.id);
			let release: () => void = () => undefined;
			const held = new Promise<void>((resolve) => {
				release = resolve;
			});
			let locked: () => void = () => undefined;
			const lockTaken = new Promise<void>((resolve) => {
				locked = resolve;
			});
			const holder = withTransaction(async (tx) => {
				await tx.query(
					"SELECT 1 FROM provider_credential WHERE id = $1 FOR UPDATE",
					[credentialId],
				);
				locked();
				await held;
			});
			await lockTaken;
			let finished = false;
			const choosing = chooseOrganization({
				deps: deps(ctx),
				workspaceId: ctx.alice.workspaceId,
				userId: ctx.alice.userId,
				choiceId: choiceIdOf(done),
				organizationId: "ada-org-1",
			}).then((result) => {
				finished = true;
				return result;
			});
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(finished).toBe(false);
			release();
			await holder;
			expect((await choosing).choiceId).not.toBeNull();
		});
	});

	it("rejects an id that is not an organization of the choice, and keeps the choice", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const done = await signInToBuffer(ctx, ctx.alice, "ada", 2);
			await expect(
				chooseOrganization({
					deps: deps(ctx),
					workspaceId: ctx.alice.workspaceId,
					userId: ctx.alice.userId,
					choiceId: choiceIdOf(done),
					organizationId: "other-org-9",
				}),
			).rejects.toThrow();
			expect(
				await getChoice(
					ctx.alice.workspaceId,
					ctx.alice.userId,
					choiceIdOf(done),
				),
			).not.toBeNull();
		});
	});

	it("refuses another workspace's choice", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const done = await signInToBuffer(ctx, ctx.alice, "ada", 2);
			await expect(
				chooseOrganization({
					deps: deps(ctx),
					workspaceId: ctx.bob.workspaceId,
					userId: ctx.bob.userId,
					choiceId: choiceIdOf(done),
					organizationId: "ada-org-1",
				}),
			).rejects.toThrow();
		});
	});
});

describe("planLimits cache", () => {
	it("calls the vendor once within an hour and again after the hour passes", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await signInToBuffer(ctx, ctx.alice, "ada", 1);
			const credentialId = z
				.string()
				.parse((await getActiveBufferCredential(ctx.alice.workspaceId))?.id);
			let clock = Date.now();
			const now = () => new Date(clock);
			const before = (await bufferCalls(credentialId, "planLimits")).length;

			expect(
				await readPlanLimits(deps(ctx, now), ctx.alice.workspaceId),
			).toEqual({
				channels: 3,
			});
			clock += 30 * 60 * 1000;
			expect(
				await readPlanLimits(deps(ctx, now), ctx.alice.workspaceId),
			).toEqual({
				channels: 3,
			});
			// The sign-in already read the limits once: both reads inside the hour use the cache.
			expect((await bufferCalls(credentialId, "planLimits")).length).toBe(
				before,
			);

			await setFakeFaults(on, { bufferPlanLimit: 5 });
			clock += PLAN_LIMITS_TTL_MS;
			expect(
				await readPlanLimits(deps(ctx, now), ctx.alice.workspaceId),
			).toEqual({
				channels: 5,
			});
			expect((await bufferCalls(credentialId, "planLimits")).length).toBe(
				before + 1,
			);
			await setFakeFaults(on, { bufferPlanLimit: 3 });
		});
	});

	it("is null before a Buffer credential exists and counts only Buffer channels", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			expect(await readPlanLimits(deps(ctx), ctx.alice.workspaceId)).toBeNull();
			expect(await getBufferUsage(deps(ctx), ctx.alice.workspaceId)).toBeNull();
			const done = await signInToBuffer(ctx, ctx.alice, "ada", 1);
			await chooseAccounts({
				workspaceId: ctx.alice.workspaceId,
				userId: ctx.alice.userId,
				choiceId: choiceIdOf(done),
				vendorChannelIds: [
					"fake-buffer-channel-ada",
					"fake-buffer-channel-ada-2",
				],
			});
			expect(await getBufferUsage(deps(ctx), ctx.alice.workspaceId)).toEqual({
				used: 2,
				limit: 3,
			});
			expect(await getBufferUsage(deps(ctx), ctx.bob.workspaceId)).toBeNull();
		});
	});

	it("refuses channels past the plan limit and creates none", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const done = await signInToBuffer(ctx, ctx.alice, "ada", 1);
			await getDb().query(
				"UPDATE provider_credential SET plan_limits = '{\"channels\": 2}'::jsonb WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			await expect(
				chooseAccounts({
					workspaceId: ctx.alice.workspaceId,
					userId: ctx.alice.userId,
					choiceId: choiceIdOf(done),
					vendorChannelIds: [
						"fake-buffer-channel-ada",
						"fake-buffer-channel-ada-2",
						"fake-buffer-channel-ada-3",
					],
				}),
			).rejects.toBeInstanceOf(BufferLimitReachedError);
			expect(await listChannels(ctx.alice.workspaceId)).toEqual([]);
			expect(
				await getChoice(
					ctx.alice.workspaceId,
					ctx.alice.userId,
					choiceIdOf(done),
				),
			).not.toBeNull();
		});
	});
});

describe("unknown plan limit", () => {
	it("refuses a Buffer pick when the limit was never cached", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const done = await signInToBuffer(ctx, ctx.alice, "ada", 1);
			await getDb().query(
				"UPDATE provider_credential SET plan_limits = NULL, plan_limits_at = NULL WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			await expect(
				chooseAccounts({
					workspaceId: ctx.alice.workspaceId,
					userId: ctx.alice.userId,
					choiceId: choiceIdOf(done),
					vendorChannelIds: ["fake-buffer-channel-ada"],
				}),
			).rejects.toBeInstanceOf(BufferLimitReachedError);
		});
	});

	it("caches the limit at the Buffer sign-in", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await signInToBuffer(ctx, ctx.alice, "ada", 1);
			expect(
				(await getActiveBufferCredential(ctx.alice.workspaceId))?.planLimits,
			).toEqual({ channels: 3 });
		});
	});

	it("drops a limit read for an old secret", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await signInToBuffer(ctx, ctx.alice, "ada", 1);
			const id = z
				.string()
				.parse((await getActiveBufferCredential(ctx.alice.workspaceId))?.id);
			await writePlanLimits(
				ctx.alice.workspaceId,
				id,
				{ channels: 9 },
				new Date(),
				-1,
			);
			expect(
				(await getActiveBufferCredential(ctx.alice.workspaceId))?.planLimits,
			).toEqual({ channels: 3 });
		});
	});
});

describe("getBufferChannels", () => {
	it("lists the channels for the platform only, and nothing for another workspace", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			expect(
				await getBufferChannels(deps(ctx), ctx.alice.workspaceId, "fake"),
			).toBeNull();
			await signInToBuffer(ctx, ctx.alice, "ada", 1);
			const mine = await getBufferChannels(
				deps(ctx),
				ctx.alice.workspaceId,
				"fake",
			);
			expect(mine?.accounts.map((a) => a.platform)).toEqual([
				"fake",
				"fake",
				"fake",
			]);
			const otherPlatform = await getBufferChannels(
				deps(ctx),
				ctx.alice.workspaceId,
				"x",
			);
			expect(otherPlatform?.accounts).toEqual([]);
			expect(
				await getBufferChannels(deps(ctx), ctx.bob.workspaceId, "fake"),
			).toBeNull();
		});
	});
});
