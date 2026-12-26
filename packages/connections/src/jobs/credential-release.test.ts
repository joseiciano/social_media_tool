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
import { createKeyRing } from "../crypto/key-ring";
import { listFakeCalls } from "../providers/fake/calls";
import { setFakeFaults } from "../providers/fake/faults";
import { createChannel } from "../stores/channel-store";
import {
	deleteCredentialIfUnused,
	upsertCredential,
} from "../stores/credential-store";
import {
	credentialReleaseJobId,
	releaseCredentialLater,
} from "./credential-release";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const on: Env = { ...env, DEV_ROUTES: "1" };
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
		const result = await getDb().query(
			"SELECT id FROM profile WHERE workspace_id = $1",
			[alice.workspaceId],
		);
		return z.string().parse(result.rows[0]?.id);
	});
	return { keyRing, alice, profileId };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function newCredential(ctx: Ctx, account: string) {
	const stored = await upsertCredential({
		keyRing: ctx.keyRing,
		workspaceId: ctx.alice.workspaceId,
		provider: "fake",
		credential: {
			externalAccountId: account,
			secret: {
				accessToken: "fake-at-1",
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

function addChannel(ctx: Ctx, credentialId: string, vendorId: string) {
	return createChannel(ctx.alice.workspaceId, {
		profileId: ctx.profileId,
		platform: "fake",
		externalAccountId: vendorId,
		handle: `@${vendorId}`,
		displayName: vendorId,
		publishVia: "api",
		credentialId,
		vendorChannelId: vendorId,
	});
}

async function release(ctx: Ctx, credentialId: string) {
	const id = credentialReleaseJobId(credentialId, Date.now());
	await using instance = await introspectWorkflowInstance(workflow, id);
	await instance.modify(async (m) => {
		await m.disableSleeps();
		await m.disableRetryDelays();
	});
	await startJob(
		"credential-release",
		{ workspaceId: ctx.alice.workspaceId, credentialId },
		{ id },
	);
	await instance.waitForStatus("complete");
	return { output: await instance.getOutput(), id };
}

const credentialExists = async (id: string) =>
	(await getDb().query("SELECT 1 FROM provider_credential WHERE id = $1", [id]))
		.rows.length === 1;
const revokes = async (credentialId: string) =>
	(await listFakeCalls(on, credentialId)).filter((c) => c.call === "revoke");

describe("credential-release job", () => {
	it("revokes an unused credential, deletes its row and logs the revoke", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const id = await newCredential(ctx, "free");
			const { output, id: jobId } = await release(ctx, id);
			expect(output).toEqual({ ran: true });
			expect(await credentialExists(id)).toBe(false);
			expect(await revokes(id)).toHaveLength(1);
			const line = logs.find((l) => l.includes('"revoke_succeeded"'));
			expect(JSON.parse(line ?? "{}")).toMatchObject({
				provider: "fake",
				credentialId: id,
				workspaceId: ctx.alice.workspaceId,
				jobId,
			});
			expect(logs.join("\n")).not.toContain("fake-rt-");
		});
	});

	it("keeps the credential and does not revoke while another channel uses it", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const id = await newCredential(ctx, "shared");
			await addChannel(ctx, id, "shared-1");
			const { output } = await release(ctx, id);
			expect(output).toEqual({ ran: false });
			expect(await credentialExists(id)).toBe(true);
			expect(await revokes(id)).toHaveLength(0);
		});
	});

	it("still deletes the row when the provider refuses the revoke for good", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const id = await newCredential(ctx, "refused");
			await setFakeFaults(on, { revoke: "permanent" });
			await release(ctx, id);
			expect(await credentialExists(id)).toBe(false);
			expect(logs.some((l) => l.includes('"revoke_failed"'))).toBe(true);
		});
	});

	it("still deletes the row when the sign-in is already gone", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const id = await newCredential(ctx, "gone");
			await setFakeFaults(on, { revoke: "reconnect" });
			await release(ctx, id);
			expect(await credentialExists(id)).toBe(false);
		});
	});

	it("ends without a run when the credential row is already gone", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const id = await newCredential(ctx, "vanished");
			await getDb().query("DELETE FROM provider_credential WHERE id = $1", [
				id,
			]);
			const { output } = await release(ctx, id);
			expect(output).toEqual({ ran: false });
		});
	});

	it("starts with runAt one hour ahead and then releases an abandoned credential", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const id = await newCredential(ctx, "abandoned");
			const runAt = new Date(Date.now() + 3_600_000);
			const startedAt = Date.now();
			const jobId = credentialReleaseJobId(id, startedAt);
			await using instance = await introspectWorkflowInstance(workflow, jobId);
			await instance.modify(async (m) => {
				await m.disableSleeps();
				await m.disableRetryDelays();
			});
			const clock = vi.spyOn(Date, "now").mockReturnValue(startedAt);
			const started = await releaseCredentialLater(ctx.alice.workspaceId, id, {
				runAt,
			});
			clock.mockRestore();
			expect(started.id).toBe(jobId);
			const line = logs.find((l) => l.includes('"job_started"'));
			expect(JSON.parse(line ?? "{}").runAt).toBe(runAt.toISOString());
			await instance.waitForStatus("complete");
			expect(await credentialExists(id)).toBe(false);
		});
	}, 30_000);

	it("never deletes a credential that a channel started using after the check", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const id = await newCredential(ctx, "raced");
			await addChannel(ctx, id, "raced-1");
			expect(await deleteCredentialIfUnused(ctx.alice.workspaceId, id)).toBe(
				false,
			);
			expect(await credentialExists(id)).toBe(true);
		});
	});
});
