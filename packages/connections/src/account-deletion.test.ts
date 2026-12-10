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
import { cleanupConnections, summarizeConnections } from "./account-deletion";
import type { ProviderAdapter } from "./contract/adapter";
import type { PlatformId, ProviderId } from "./contract/types";
import { createKeyRing } from "./crypto/key-ring";
import { fakeAdapter } from "./providers/fake/adapter";
import { listFakeCalls } from "./providers/fake/calls";
import { setFakeFaults } from "./providers/fake/faults";
import { createChannel } from "./stores/channel-store";
import { upsertCredential } from "./stores/credential-store";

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
	const { alice } = await users.pair();
	const profileId = await users.inRequest(async () => {
		const result = await getDb().query(
			"SELECT id FROM profile WHERE workspace_id = $1",
			[alice.workspaceId],
		);
		return z.string().parse(result.rows[0]?.id);
	});
	return { keyRing, alice, profileId };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function newCredential(ctx: Ctx, provider: ProviderId, account: string) {
	const stored = await upsertCredential({
		keyRing: ctx.keyRing,
		workspaceId: ctx.alice.workspaceId,
		provider,
		credential: {
			externalAccountId: account,
			secret: {
				accessToken: `fake-at-${crypto.randomUUID()}`,
				refreshToken: `fake-rt-${crypto.randomUUID()}`,
				handle: account,
				accountCount: 3,
			},
			accessExpiresAt: new Date(Date.now() + 3_600_000),
			refreshExpiresAt: null,
			scopes: ["fake.read"],
		},
	});
	return stored.id;
}

function addChannel(
	ctx: Ctx,
	credentialId: string,
	vendorId: string,
	options: { platform?: PlatformId; publishVia?: "api" | "buffer" } = {},
) {
	return createChannel(ctx.alice.workspaceId, {
		profileId: ctx.profileId,
		platform: options.platform ?? "fake",
		externalAccountId: vendorId,
		handle: `@${vendorId}`,
		displayName: vendorId,
		publishVia: options.publishVia ?? "api",
		credentialId,
		vendorChannelId: vendorId,
	});
}

/** A Fake-shaped adapter that pretends to be another provider. `revoke` runs `onRevoke`; without it there is no revoke. */
function stubAdapter(
	id: ProviderId,
	displayName: string,
	onRevoke?: (credentialId: string) => Promise<void>,
): ProviderAdapter {
	const { revoke: _revoke, ...rest } = fakeAdapter as ProviderAdapter;
	return {
		...rest,
		id,
		displayName,
		capabilities: { ...rest.capabilities, revoke: onRevoke !== undefined },
		...(onRevoke
			? { revoke: async (_ctx, cred) => onRevoke(cred.credentialId) }
			: {}),
	};
}

const stubs =
	(...adapters: ProviderAdapter[]) =>
	(providerId: string): ProviderAdapter => {
		const found = adapters.find((a) => a.id === providerId);
		if (!found) throw new Error("unknown");
		return found;
	};

const revokes = async (credentialId: string) =>
	(await listFakeCalls(on, credentialId)).filter((c) => c.call === "revoke");
const logLines = (msg: string) =>
	logs
		.filter((l) => l.startsWith("{"))
		.map((l) => JSON.parse(l) as Record<string, unknown>)
		.filter((l) => l.msg === msg);

const SINGULAR =
	"1 connected account is disconnected, and our access to it is removed.";

describe("summarizeConnections", () => {
	it("returns no lines for a workspace without channels, even with an unused credential", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			expect(
				await summarizeConnections(ctx.alice.workspaceId, { env: on }),
			).toEqual([]);
			await newCredential(ctx, "fake", "orphan");
			expect(
				await summarizeConnections(ctx.alice.workspaceId, { env: on }),
			).toEqual([]);
		});
	});

	it("uses the singular line for one channel and counts channels, not credentials, for more", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const first = await newCredential(ctx, "fake", "one");
			await addChannel(ctx, first, "one-1");
			expect(
				await summarizeConnections(ctx.alice.workspaceId, { env: on }),
			).toEqual([SINGULAR]);

			await addChannel(ctx, first, "one-2");
			expect(
				await summarizeConnections(ctx.alice.workspaceId, { env: on }),
			).toEqual([
				"2 connected accounts are disconnected, and our access to each one is removed.",
			]);
		});
	});

	it("counts the channels of one revoking Buffer credential, not the credential", async () => {
		const ctx = await setup();
		const buffer = stubAdapter("buffer", "Buffer", async () => {});
		await users.inRequest(async () => {
			const cred = await newCredential(ctx, "buffer", "org");
			await addChannel(ctx, cred, "b-1", { publishVia: "buffer" });
			await addChannel(ctx, cred, "b-2", { publishVia: "buffer" });
			expect(
				await summarizeConnections(ctx.alice.workspaceId, {
					env: on,
					getAdapter: stubs(buffer),
				}),
			).toEqual([
				"2 connected accounts are disconnected, and our access to each one is removed.",
			]);
		});
	});

	it("names the dev Buffer provider, which cannot revoke, in the no-access line", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const cred = await newCredential(ctx, "buffer", "org");
			await addChannel(ctx, cred, "b-1", { publishVia: "buffer" });
			expect(
				await summarizeConnections(ctx.alice.workspaceId, { env: on }),
			).toEqual([
				"Buffer has no way for us to remove our access. Remove the app in its settings if you want it gone before the sign-in expires.",
			]);
		});
	});

	it("names only the provider that cannot revoke, next to the count of those that can", async () => {
		const ctx = await setup();
		const linkedin = stubAdapter("linkedin", "LinkedIn");
		await users.inRequest(async () => {
			const fake = await newCredential(ctx, "fake", "f");
			await addChannel(ctx, fake, "f-1");
			const li = await newCredential(ctx, "linkedin", "li");
			await addChannel(ctx, li, "li-1", { platform: "linkedin" });
			expect(
				await summarizeConnections(ctx.alice.workspaceId, {
					env: on,
					getAdapter: stubs(fakeAdapter, linkedin),
				}),
			).toEqual([
				SINGULAR,
				"LinkedIn has no way for us to remove our access. Remove the app in its settings if you want it gone before the sign-in expires.",
			]);
		});
	});

	it("sorts several non-revoking providers by display name and uses the plural form", async () => {
		const ctx = await setup();
		const linkedin = stubAdapter("linkedin", "LinkedIn");
		const buffer = stubAdapter("buffer", "Buffer");
		await users.inRequest(async () => {
			const li = await newCredential(ctx, "linkedin", "li");
			await addChannel(ctx, li, "li-1", { platform: "linkedin" });
			const bu = await newCredential(ctx, "buffer", "bu");
			await addChannel(ctx, bu, "bu-1", { publishVia: "buffer" });
			expect(
				await summarizeConnections(ctx.alice.workspaceId, {
					env: on,
					getAdapter: stubs(linkedin, buffer),
				}),
			).toEqual([
				"Buffer and LinkedIn have no way for us to remove our access. Remove the app in their settings if you want it gone before the sign-in expires.",
			]);
		});
	});

	it("joins three providers with a comma and 'and'", async () => {
		const ctx = await setup();
		const linkedin = stubAdapter("linkedin", "LinkedIn");
		const buffer = stubAdapter("buffer", "Buffer");
		const x = stubAdapter("x", "X");
		await users.inRequest(async () => {
			const li = await newCredential(ctx, "linkedin", "li");
			await addChannel(ctx, li, "li-1", { platform: "linkedin" });
			const bu = await newCredential(ctx, "buffer", "bu");
			await addChannel(ctx, bu, "bu-1", { publishVia: "buffer" });
			const xc = await newCredential(ctx, "x", "xx");
			await addChannel(ctx, xc, "x-1", { platform: "x" });
			const lines = await summarizeConnections(ctx.alice.workspaceId, {
				env: on,
				getAdapter: stubs(linkedin, buffer, x),
			});
			expect(lines).toEqual([
				"Buffer, LinkedIn and X have no way for us to remove our access. Remove the app in their settings if you want it gone before the sign-in expires.",
			]);
		});
	});

	it("never shows the no-access line for a workspace with Fake channels only", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const cred = await newCredential(ctx, "fake", "f");
			await addChannel(ctx, cred, "f-1");
			const lines = await summarizeConnections(ctx.alice.workspaceId, {
				env: on,
			});
			expect(lines.join(" ")).not.toContain("no way");
		});
	});
});

describe("cleanupConnections", () => {
	it("revokes every credential of the workspace and logs each success without a token", async () => {
		const ctx = await setup();
		const a = await users.inRequest(() => newCredential(ctx, "fake", "a"));
		const b = await users.inRequest(() => newCredential(ctx, "fake", "b"));
		await cleanupConnections(ctx.alice.workspaceId, { env: on });
		expect(await revokes(a)).toHaveLength(1);
		expect(await revokes(b)).toHaveLength(1);
		expect(
			logLines("revoke_succeeded")
				.map((l) => l.credentialId)
				.sort(),
		).toEqual([a, b].sort());
		expect(logs.join("\n")).not.toContain("fake-rt-");
		expect(logs.join("\n")).not.toContain("fake-at-");
	});

	it("logs a vendor failure with its credential and provider and still revokes the other credential", async () => {
		const ctx = await setup();
		const a = await users.inRequest(() => newCredential(ctx, "fake", "a"));
		const b = await users.inRequest(() => newCredential(ctx, "fake", "b"));
		await setFakeFaults(on, { revoke: "permanent" });
		await cleanupConnections(ctx.alice.workspaceId, { env: on });

		const failed = logLines("revoke_failed");
		expect(failed).toHaveLength(1);
		expect(failed[0]).toMatchObject({
			provider: "fake",
			workspaceId: ctx.alice.workspaceId,
		});
		const failedId = String(failed[0]?.credentialId);
		expect([a, b]).toContain(failedId);
		const otherId = failedId === a ? b : a;
		const succeeded = logLines("revoke_succeeded");
		expect(succeeded).toHaveLength(1);
		expect(succeeded[0]?.credentialId).toBe(otherId);
		expect(await revokes(a)).toHaveLength(1);
		expect(await revokes(b)).toHaveLength(1);
		expect(logs.join("\n")).not.toContain("fake-rt-");
		expect(logs.join("\n")).not.toContain("fake-at-");
	});

	it("never calls a provider whose capabilities say it cannot revoke and still revokes the others", async () => {
		const ctx = await setup();
		const calls: string[] = [];
		const linkedin: ProviderAdapter = {
			...stubAdapter("linkedin", "LinkedIn", async (id) => {
				calls.push(id);
			}),
			capabilities: { ...fakeAdapter.capabilities, revoke: false },
		};
		const fake = await users.inRequest(() => newCredential(ctx, "fake", "f"));
		await users.inRequest(() => newCredential(ctx, "linkedin", "li"));
		await cleanupConnections(ctx.alice.workspaceId, {
			env: on,
			getAdapter: stubs(fakeAdapter, linkedin),
		});
		expect(calls).toEqual([]);
		expect(await revokes(fake)).toHaveLength(1);
		expect(logLines("revoke_succeeded")).toHaveLength(1);
		expect(logLines("revoke_failed")).toEqual([]);
	});

	it("is harmless to run twice", async () => {
		const ctx = await setup();
		const a = await users.inRequest(() => newCredential(ctx, "fake", "a"));
		await cleanupConnections(ctx.alice.workspaceId, { env: on });
		await cleanupConnections(ctx.alice.workspaceId, { env: on });
		expect(await revokes(a)).toHaveLength(2);
		expect(logLines("revoke_failed")).toEqual([]);
	});

	it("logs a revoke that never answers as a timeout and goes on to the next credential", async () => {
		const ctx = await setup();
		const done: string[] = [];
		const hanging = stubAdapter(
			"linkedin",
			"LinkedIn",
			() => new Promise(() => {}),
		);
		const quick = stubAdapter("x", "X", async (id) => {
			done.push(id);
		});
		const li = await users.inRequest(() =>
			newCredential(ctx, "linkedin", "li"),
		);
		const xc = await users.inRequest(() => newCredential(ctx, "x", "xx"));
		await cleanupConnections(ctx.alice.workspaceId, {
			env: on,
			getAdapter: stubs(hanging, quick),
			revokeTimeoutMs: 50,
		});
		const failed = logLines("revoke_failed");
		expect(failed).toHaveLength(1);
		expect(failed[0]).toMatchObject({
			provider: "linkedin",
			credentialId: li,
			reason: "timeout",
		});
		expect(done).toEqual([xc]);
		expect(logLines("revoke_succeeded")).toHaveLength(1);
	});

	it("aborts the vendor request of a revoke that times out", async () => {
		const ctx = await setup();
		let aborted = false;
		const base = stubAdapter("linkedin", "LinkedIn", async () => {});
		const hanging: ProviderAdapter = {
			...base,
			revoke: async (adapterCtx) => {
				await adapterCtx.fetch("https://vendor.test/revoke");
			},
		};
		await users.inRequest(() => newCredential(ctx, "linkedin", "li"));
		await cleanupConnections(ctx.alice.workspaceId, {
			env: on,
			getAdapter: stubs(hanging),
			revokeTimeoutMs: 50,
			fetch: ((_url: unknown, init?: RequestInit) =>
				new Promise((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => {
						aborted = true;
						reject(new Error("aborted"));
					});
				})) as typeof fetch,
		});
		expect(aborted).toBe(true);
		expect(logLines("revoke_failed")[0]).toMatchObject({ reason: "timeout" });
	});

	it("logs a stored secret that no longer fits the adapter and goes on", async () => {
		const ctx = await setup();
		const strict: ProviderAdapter = {
			...stubAdapter("linkedin", "LinkedIn", async () => {}),
			secretSchema: z.object({ nope: z.string() }),
		} as ProviderAdapter;
		const li = await users.inRequest(() =>
			newCredential(ctx, "linkedin", "li"),
		);
		await cleanupConnections(ctx.alice.workspaceId, {
			env: on,
			getAdapter: stubs(strict),
		});
		expect(logLines("revoke_failed")[0]).toMatchObject({
			credentialId: li,
			reason: "ZodError",
		});
	});

	it("fails the step on a database error", async () => {
		const ctx = await setup();
		await users.inRequest(() => newCredential(ctx, "fake", "a"));
		const brokenDb = { ...on, DB_WS_PROXY: "localhost:1/v1" } as Env;
		await expect(
			cleanupConnections(ctx.alice.workspaceId, { env: brokenDb }),
		).rejects.toThrow();
	});

	it("does not fail the step on a vendor failure", async () => {
		const ctx = await setup();
		await users.inRequest(() => newCredential(ctx, "fake", "a"));
		await setFakeFaults(on, { revoke: "permanent" });
		await expect(
			cleanupConnections(ctx.alice.workspaceId, { env: on }),
		).resolves.toBeUndefined();
		expect(logLines("revoke_failed")).toHaveLength(1);
	});
});
