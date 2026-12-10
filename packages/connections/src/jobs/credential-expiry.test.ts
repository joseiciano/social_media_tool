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
import type { ProviderAdapter } from "../contract/adapter";
import { withChannelCredential } from "../credentials/with-channel-credential";
import { createKeyRing } from "../crypto/key-ring";
import { completeCallback } from "../oauth/complete-callback";
import { startAuthorization } from "../oauth/start-authorization";
import { fakeAdapter } from "../providers/fake/adapter";
import { makeFakeAuthorizationCode } from "../providers/fake/authorization";
import { listFakeCalls } from "../providers/fake/calls";
import { setFakeFaults } from "../providers/fake/faults";
import { createChannel, listChannels } from "../stores/channel-store";
import {
	getCredentialVersionStatus,
	markReconnectNeeded,
	upsertCredential,
} from "../stores/credential-store";
import {
	credentialExpiryJobId,
	refreshForExpiry,
	startCredentialExpiryCheck,
} from "./credential-expiry";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const on: Env = { ...env, DEV_ROUTES: "1" };
const workflow = (env as unknown as Record<string, Workflow>)
	.CREDENTIAL_EXPIRY_WORKFLOW as Workflow;
const DAY = 24 * 60 * 60 * 1000;

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());

const parsed = () =>
	logs
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line) as Record<string, unknown>);
const startedExpiry = () =>
	parsed().filter(
		(line) => line.msg === "job_started" && line.type === "credential-expiry",
	);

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
	return { keyRing, alice: { ...alice, profileId } };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function newCredential(
	ctx: Ctx,
	input: {
		refreshExpiresInMs: number | null;
		accessExpiresInMs?: number;
		lifetimeDays?: number;
	},
) {
	const handle = `h${crypto.randomUUID().slice(0, 8)}`;
	const stored = await upsertCredential({
		keyRing: ctx.keyRing,
		workspaceId: ctx.alice.workspaceId,
		provider: "fake",
		credential: {
			externalAccountId: handle,
			secret: {
				accessToken: "fake-at-1",
				refreshToken: `fake-rt-${crypto.randomUUID()}`,
				handle,
				accountCount: 1,
				...(input.lifetimeDays === undefined
					? {}
					: { refreshLifetimeDays: input.lifetimeDays }),
			},
			accessExpiresAt: new Date(
				Date.now() + (input.accessExpiresInMs ?? 3_600_000),
			),
			refreshExpiresAt:
				input.refreshExpiresInMs === null
					? null
					: new Date(Date.now() + input.refreshExpiresInMs),
			scopes: ["fake.read"],
		},
	});
	return { ...stored, handle };
}

async function addChannel(ctx: Ctx, credentialId: string, handle: string) {
	return createChannel(ctx.alice.workspaceId, {
		profileId: ctx.alice.profileId,
		platform: "fake",
		externalAccountId: handle,
		handle: `@${handle}`,
		displayName: handle,
		publishVia: "api",
		credentialId,
		vendorChannelId: `fake-channel-${handle}`,
	});
}

async function runJob(ctx: Ctx, credentialId: string, version: number) {
	const id = credentialExpiryJobId(credentialId, version);
	await using instance = await introspectWorkflowInstance(workflow, id);
	await instance.modify(async (m) => {
		await m.disableSleeps();
		await m.disableRetryDelays();
	});
	await startJob(
		"credential-expiry",
		{ workspaceId: ctx.alice.workspaceId, credentialId, version },
		{ id },
	);
	await instance.waitForStatus("complete");
	return instance.getOutput();
}

const expiryOf = async (credentialId: string) => {
	const row = await getDb().query<{
		version: number;
		refresh_expires_at: Date | null;
	}>(
		"SELECT version, refresh_expires_at FROM provider_credential WHERE id = $1",
		[credentialId],
	);
	return row.rows[0];
};
const refreshCalls = async (credentialId: string) =>
	(await listFakeCalls(on, credentialId)).filter((c) => c.call === "refresh");

describe("credential-expiry job", () => {
	it("exits without a vendor call when the credential has another version", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const stored = await newCredential(ctx, {
				refreshExpiresInMs: 6 * DAY,
				lifetimeDays: 30,
			});
			const output = await runJob(ctx, stored.id, stored.version + 1);
			expect(output).toEqual({ ran: false });
			expect(await refreshCalls(stored.id)).toHaveLength(0);
			expect((await expiryOf(stored.id))?.version).toBe(stored.version);
		});
	});

	it("exits without a vendor call when the credential needs a new sign-in", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const stored = await newCredential(ctx, {
				refreshExpiresInMs: 6 * DAY,
				lifetimeDays: 30,
			});
			await markReconnectNeeded(getDb(), {
				workspaceId: ctx.alice.workspaceId,
				credentialId: stored.id,
				reason: "sign-in expired",
			});
			expect(await runJob(ctx, stored.id, stored.version)).toEqual({
				ran: false,
			});
			expect(await refreshCalls(stored.id)).toHaveLength(0);
		});
	});

	it("writes the tokens and starts the next instance when the refresh moves the end later", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const stored = await newCredential(ctx, {
				refreshExpiresInMs: 6 * DAY,
				lifetimeDays: 30,
			});
			expect(await runJob(ctx, stored.id, stored.version)).toEqual({
				ran: true,
			});
			const after = await expiryOf(stored.id);
			expect(after?.version).toBe(stored.version + 1);
			expect(after?.refresh_expires_at?.getTime()).toBeGreaterThan(
				Date.now() + 29 * DAY,
			);
			const next = startedExpiry().find(
				(line) =>
					line.jobId === credentialExpiryJobId(stored.id, stored.version + 1),
			);
			expect(next).toBeDefined();
			expect(Date.parse(String(next?.runAt))).toBe(
				(after?.refresh_expires_at?.getTime() ?? 0) - 7 * DAY,
			);
			expect(logs.join("\n")).not.toContain("fake-rt-");
		});
	});

	it("starts no next instance and leaves the end unchanged when the refresh does not move it", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const stored = await newCredential(ctx, { refreshExpiresInMs: 6 * DAY });
			const before = await expiryOf(stored.id);
			await runJob(ctx, stored.id, stored.version);
			expect(await refreshCalls(stored.id)).toHaveLength(1);
			const after = await expiryOf(stored.id);
			expect(after?.refresh_expires_at).toEqual(before?.refresh_expires_at);
			expect(
				startedExpiry().filter((line) =>
					String(line.jobId).includes(stored.id),
				),
			).toHaveLength(1);
		});
	});

	it("marks the credential reconnect_needed when the vendor ended the sign-in", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const stored = await newCredential(ctx, { refreshExpiresInMs: 6 * DAY });
			await setFakeFaults(on, { refresh: "reconnect" });
			await runJob(ctx, stored.id, stored.version);
			const status = await getCredentialVersionStatus(
				ctx.alice.workspaceId,
				stored.id,
			);
			expect(status?.status).toBe("reconnect_needed");
		});
	});

	it("makes no vendor call for a provider that cannot refresh", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const stored = await newCredential(ctx, { refreshExpiresInMs: null });
			const refresh = vi.fn();
			const noRefresh = {
				...fakeAdapter,
				capabilities: { ...fakeAdapter.capabilities, refresh: false },
				refresh,
			} as unknown as ProviderAdapter;
			const result = await refreshForExpiry(
				{
					workspaceId: ctx.alice.workspaceId,
					credentialId: stored.id,
					version: stored.version,
				},
				{ env: on, jobId: "job-x", log: () => undefined },
				() => noRefresh,
			);
			expect(result).toEqual({ outcome: "no_refresh" });
			expect(refresh).not.toHaveBeenCalled();
			expect(await refreshCalls(stored.id)).toHaveLength(0);
		});
	});
});

describe("starting the expiry check on a token write", () => {
	it("starts one instance with the credential version in its id after connect", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const started = await startAuthorization({
				env: on,
				keyRing: ctx.keyRing,
				session: ctx.alice,
				provider: "fake",
				query: new URLSearchParams({
					intent: "connect",
					profile: ctx.alice.profileId,
					platform: "fake",
				}),
				requestId: "req-e1",
			});
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const state = new URL(started.location).searchParams.get("state") ?? "";
			await completeCallback({
				env: on,
				keyRing: ctx.keyRing,
				session: ctx.alice,
				provider: "fake",
				params: new URLSearchParams({
					code: makeFakeAuthorizationCode({
						handle: "expiring",
						accounts: 1,
						refreshDays: 60,
					}),
					state,
				}),
				requestId: "req-e1",
			});
			const channel = (await listChannels(ctx.alice.workspaceId))[0];
			const row = await getDb().query<{ id: string; version: number }>(
				"SELECT id, version FROM provider_credential WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			const credential = row.rows[0];
			expect(channel).toBeDefined();
			const lines = startedExpiry();
			expect(lines).toHaveLength(1);
			expect(lines[0]?.jobId).toBe(
				credentialExpiryJobId(
					String(credential?.id),
					Number(credential?.version),
				),
			);
		});
	});

	it("starts one instance for the new version after a reconnect", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const stored = await newCredential(ctx, {
				refreshExpiresInMs: 60 * DAY,
				lifetimeDays: 60,
			});
			const channel = await addChannel(ctx, stored.id, stored.handle);
			const started = await startAuthorization({
				env: on,
				keyRing: ctx.keyRing,
				session: ctx.alice,
				provider: "fake",
				query: new URLSearchParams({
					intent: "reconnect",
					channel: channel.id,
				}),
				requestId: "req-e2",
			});
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const state = new URL(started.location).searchParams.get("state") ?? "";
			await completeCallback({
				env: on,
				keyRing: ctx.keyRing,
				session: ctx.alice,
				provider: "fake",
				params: new URLSearchParams({
					code: makeFakeAuthorizationCode({
						handle: stored.handle,
						accounts: 1,
						refreshDays: 60,
					}),
					state,
				}),
				requestId: "req-e2",
			});
			const lines = startedExpiry().filter((line) =>
				String(line.jobId).includes(stored.id),
			);
			expect(lines.map((line) => line.jobId)).toEqual([
				credentialExpiryJobId(stored.id, stored.version + 1),
			]);
		});
	});

	it("starts one instance for the new version after a refresh on use", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const stored = await newCredential(ctx, {
				refreshExpiresInMs: 60 * DAY,
				accessExpiresInMs: 60_000,
				lifetimeDays: 60,
			});
			const channel = await addChannel(ctx, stored.id, stored.handle);
			await withChannelCredential(
				{ env: on, keyRing: ctx.keyRing },
				channel.id,
				ctx.alice.workspaceId,
				async () => "ok",
			);
			const lines = startedExpiry().filter((line) =>
				String(line.jobId).includes(stored.id),
			);
			expect(lines.map((line) => line.jobId)).toEqual([
				credentialExpiryJobId(stored.id, stored.version + 1),
			]);
		});
	});

	it("starts one instance after a refresh on use that moves the end later by less than 7 days", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const stored = await newCredential(ctx, {
				refreshExpiresInMs: 58 * DAY,
				accessExpiresInMs: 60_000,
				lifetimeDays: 60,
			});
			const channel = await addChannel(ctx, stored.id, stored.handle);
			await withChannelCredential(
				{ env: on, keyRing: ctx.keyRing },
				channel.id,
				ctx.alice.workspaceId,
				async () => "ok",
			);
			const lines = startedExpiry().filter((line) =>
				String(line.jobId).includes(stored.id),
			);
			expect(lines.map((line) => line.jobId)).toEqual([
				credentialExpiryJobId(stored.id, stored.version + 1),
			]);
		});
	});

	it("starts nothing after a refresh on use that leaves the end unchanged", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const stored = await newCredential(ctx, {
				refreshExpiresInMs: 60 * DAY,
				accessExpiresInMs: 60_000,
			});
			const channel = await addChannel(ctx, stored.id, stored.handle);
			await withChannelCredential(
				{ env: on, keyRing: ctx.keyRing },
				channel.id,
				ctx.alice.workspaceId,
				async () => "ok",
			);
			expect((await expiryOf(stored.id))?.version).toBe(stored.version + 1);
			expect(
				startedExpiry().filter((line) =>
					String(line.jobId).includes(stored.id),
				),
			).toHaveLength(0);
		});
	});

	it("the check for an older version still runs when a refresh on use left the end unchanged", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const stored = await newCredential(ctx, {
				refreshExpiresInMs: 6 * DAY,
				accessExpiresInMs: 60_000,
			});
			const channel = await addChannel(ctx, stored.id, stored.handle);
			await withChannelCredential(
				{ env: on, keyRing: ctx.keyRing },
				channel.id,
				ctx.alice.workspaceId,
				async () => "ok",
			);
			expect((await expiryOf(stored.id))?.version).toBe(stored.version + 1);
			expect(await refreshCalls(stored.id)).toHaveLength(1);
			expect(await runJob(ctx, stored.id, stored.version)).toEqual({
				ran: true,
			});
			expect(await refreshCalls(stored.id)).toHaveLength(2);
			expect((await expiryOf(stored.id))?.version).toBe(stored.version + 2);
			expect(
				startedExpiry()
					.filter((line) => String(line.jobId).includes(stored.id))
					.map((line) => line.jobId),
			).toEqual([credentialExpiryJobId(stored.id, stored.version)]);
		});
	});

	it("the check for an older version exits when a refresh on use moved the end later", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const stored = await newCredential(ctx, {
				refreshExpiresInMs: 6 * DAY,
				accessExpiresInMs: 60_000,
				lifetimeDays: 30,
			});
			const channel = await addChannel(ctx, stored.id, stored.handle);
			await withChannelCredential(
				{ env: on, keyRing: ctx.keyRing },
				channel.id,
				ctx.alice.workspaceId,
				async () => "ok",
			);
			expect(
				startedExpiry()
					.filter((line) => String(line.jobId).includes(stored.id))
					.map((line) => line.jobId),
			).toEqual([credentialExpiryJobId(stored.id, stored.version + 1)]);
			expect(await runJob(ctx, stored.id, stored.version)).toEqual({
				ran: false,
			});
			expect(await refreshCalls(stored.id)).toHaveLength(1);
		});
	});

	it("starts nothing when the sign-in does not end or ends within 7 days", async () => {
		const ctx = await setup();
		const base = {
			workspaceId: ctx.alice.workspaceId,
			credentialId: crypto.randomUUID(),
			version: 1,
			provider: "fake",
		};
		const now = new Date();
		await startCredentialExpiryCheck({
			...base,
			accessExpiresAt: null,
			refreshExpiresAt: null,
			canRefresh: true,
		});
		await startCredentialExpiryCheck({
			...base,
			accessExpiresAt: null,
			refreshExpiresAt: new Date(now.getTime() + 3 * DAY),
			canRefresh: true,
		});
		expect(startedExpiry()).toHaveLength(0);
	});

	it("runs at the access expiry minus 7 days for a provider that cannot refresh", async () => {
		const ctx = await setup();
		const credentialId = crypto.randomUUID();
		const accessExpiresAt = new Date(Date.now() + 60 * DAY);
		await startCredentialExpiryCheck({
			workspaceId: ctx.alice.workspaceId,
			credentialId,
			version: 2,
			provider: "linkedin",
			accessExpiresAt,
			refreshExpiresAt: null,
			canRefresh: false,
		});
		const [line] = startedExpiry();
		expect(line?.jobId).toBe(credentialExpiryJobId(credentialId, 2));
		expect(Date.parse(String(line?.runAt))).toBe(
			accessExpiresAt.getTime() - 7 * DAY,
		);
	});
});
