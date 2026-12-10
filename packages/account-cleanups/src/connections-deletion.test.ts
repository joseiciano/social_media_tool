import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
	createChannel,
	createKeyRing,
	listFakeCalls,
	setFakeFaults,
	upsertCredential,
} from "@app/connections";
import { getDb, withStepDb } from "@app/db";
import { startJob } from "@app/jobs";
import { createTestUsers, type TestUser } from "@app/testing";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import "./index";

const dbConfig = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};
const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
const workflow = (env as unknown as Record<string, Workflow>)
	.ACCOUNT_DELETION_WORKFLOW as Workflow;
const on: Env = { ...env, DEV_ROUTES: "1" };

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => users.cleanup());

const sql = <T>(text: string, params: unknown[] = []) =>
	withStepDb(
		dbConfig,
		async () => (await getDb().query(text, params)).rows as T[],
	);
const count = async (text: string, id: string) =>
	Number((await sql<{ n: string }>(text, [id]))[0]?.n);

async function userWithTwoChannels(): Promise<{
	user: TestUser;
	credentialIds: string[];
}> {
	const user = await users.create("doomed");
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const credentialIds = await withStepDb(dbConfig, async () => {
		const profile = await getDb().query<{ id: string }>(
			"SELECT id FROM profile WHERE workspace_id = $1",
			[user.workspaceId],
		);
		const ids: string[] = [];
		for (const account of ["one", "two"]) {
			const credential = await upsertCredential({
				keyRing,
				workspaceId: user.workspaceId,
				provider: "fake",
				credential: {
					externalAccountId: account,
					secret: {
						accessToken: "fake-at-1",
						refreshToken: `fake-rt-${crypto.randomUUID()}`,
						handle: account,
						accountCount: 1,
					},
					accessExpiresAt: new Date(Date.now() + 3_600_000),
					refreshExpiresAt: null,
					scopes: ["fake.read"],
				},
			});
			await createChannel(user.workspaceId, {
				profileId: String(profile.rows[0]?.id),
				platform: "fake",
				externalAccountId: account,
				handle: `@${account}`,
				displayName: account,
				publishVia: "api",
				credentialId: credential.id,
				vendorChannelId: account,
			});
			ids.push(credential.id);
		}
		return ids;
	});
	return { user, credentialIds };
}

it("finishes the deletion when one vendor revoke fails for good: both credentials are tried and every row is gone", async () => {
	const { user, credentialIds } = await userWithTwoChannels();
	const requestedAt = Date.now();
	await sql("UPDATE workspace SET deletion_requested_at = $2 WHERE id = $1", [
		user.workspaceId,
		new Date(requestedAt),
	]);
	await setFakeFaults(on, { revoke: "permanent" });

	const id = `account-deletion-${user.workspaceId}-${requestedAt}`;
	await using instance = await introspectWorkflowInstance(workflow, id);
	await instance.modify(async (m) => {
		await m.disableSleeps();
		await m.disableRetryDelays();
	});
	await startJob(
		"account-deletion",
		{ userId: user.userId, workspaceId: user.workspaceId, requestedAt },
		{ id },
	);
	await instance.waitForStatus("complete");
	expect(await instance.getOutput()).toEqual({ ran: true });

	for (const credentialId of credentialIds) {
		const calls = await listFakeCalls(on, credentialId);
		expect(calls.filter((c) => c.call === "revoke")).toHaveLength(1);
	}
	const lines = logs
		.filter((l) => l.startsWith("{"))
		.map((l) => JSON.parse(l) as Record<string, unknown>);
	expect(lines.filter((l) => l.msg === "revoke_failed")).toHaveLength(1);
	expect(lines.filter((l) => l.msg === "revoke_succeeded")).toHaveLength(1);

	const w = user.workspaceId;
	expect(
		await count("SELECT count(*) AS n FROM workspace WHERE id = $1", w),
	).toBe(0);
	expect(
		await count(
			"SELECT count(*) AS n FROM provider_credential WHERE workspace_id = $1",
			w,
		),
	).toBe(0);
	expect(
		await count("SELECT count(*) AS n FROM channel WHERE workspace_id = $1", w),
	).toBe(0);
	expect(
		await count('SELECT count(*) AS n FROM "user" WHERE id = $1', user.userId),
	).toBe(0);
});
