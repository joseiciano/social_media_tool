import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
	createChannel,
	createKeyRing,
	upsertCredential,
} from "@app/connections";
import { getDb, withStepDb } from "@app/db";
import { startJob } from "@app/jobs";
import { createTestUsers } from "@app/testing";
import { listAccountCleanups, summarizeAccountDeletion } from "@app/workspace";
import { afterAll, afterEach, expect, it, vi } from "vitest";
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

afterAll(() => users.cleanup());
afterEach(() => vi.restoreAllMocks());

const sql = <T>(text: string, params: unknown[] = []) =>
	withStepDb(
		dbConfig,
		async () => (await getDb().query(text, params)).rows as T[],
	);

it("registers buffer-posts in the vendor phase, after stop and before revoke", () => {
	const names = listAccountCleanups().map((e) => `${e.phase}:${e.name}`);
	expect(names).toContain("vendor:buffer-posts");
	expect(names.indexOf("stop:scheduler")).toBeLessThan(
		names.indexOf("vendor:buffer-posts"),
	);
	expect(names.indexOf("vendor:buffer-posts")).toBeLessThan(
		names.indexOf("revoke:connections"),
	);
});

it("the workflow deletes the unsent Buffer post before the tokens go, and the confirmation names it", async () => {
	const user = await users.create("doomed");
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const accessToken = `buffer-at-${crypto.randomUUID()}`;
	const bufferPostIds = [
		`bp-${crypto.randomUUID()}`,
		`bp-${crypto.randomUUID()}`,
	];
	await withStepDb(dbConfig, async () => {
		const profile = await getDb().query<{ id: string }>(
			"SELECT id FROM profile WHERE workspace_id = $1",
			[user.workspaceId],
		);
		const credential = await upsertCredential({
			keyRing,
			workspaceId: user.workspaceId,
			provider: "buffer",
			credential: {
				externalAccountId: "buffer-account",
				secret: {
					accessToken,
					refreshToken: "buffer-rt",
					handle: "buffer",
					accountCount: 1,
				},
				accessExpiresAt: new Date(Date.now() + 3_600_000),
				refreshExpiresAt: null,
				scopes: ["posts:write"],
			},
		});
		const channel = await createChannel(user.workspaceId, {
			profileId: String(profile.rows[0]?.id),
			platform: "x",
			externalAccountId: "x-1",
			handle: "@x",
			displayName: "X",
			publishVia: "buffer",
			credentialId: credential.id,
			vendorChannelId: "buffer-channel-x",
		});
		for (const [index, bufferPostId] of bufferPostIds.entries()) {
			await getDb().query(
				"INSERT INTO buffer_post (workspace_id, channel_id, credential_id, buffer_post_id, status) VALUES ($1, $2, $3, $4, $5)",
				[
					user.workspaceId,
					channel.id,
					credential.id,
					bufferPostId,
					index === 0 ? "pending" : "sent",
				],
			);
		}
	});

	const lines = await users.inRequest(() =>
		summarizeAccountDeletion(user.workspaceId),
	);
	expect(lines).toContain(
		"1 post we sent to Buffer that Buffer has not published yet is deleted from Buffer. If Buffer cannot delete it, delete it in Buffer yourself.",
	);

	const sent: Array<{ operation: unknown; id: unknown; auth: string | null }> =
		[];
	vi.spyOn(globalThis, "fetch").mockImplementation((async (
		input: RequestInfo | URL,
		init?: RequestInit,
	) => {
		const request = new Request(input, init);
		const body = JSON.parse(await request.text()) as {
			operationName?: unknown;
			variables?: { input?: { id?: unknown } };
		};
		sent.push({
			operation: body.operationName,
			id: body.variables?.input?.id,
			auth: request.headers.get("authorization"),
		});
		return new Response(
			JSON.stringify({
				data: { deletePost: { __typename: "DeletePostSuccess" } },
			}),
			{ headers: { "content-type": "application/json" } },
		);
	}) as typeof fetch);

	const requestedAt = Date.now();
	await sql("UPDATE workspace SET deletion_requested_at = $2 WHERE id = $1", [
		user.workspaceId,
		new Date(requestedAt),
	]);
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

	const deletes = sent.filter((call) => call.operation === "DeletePost");
	expect(deletes).toEqual([
		{
			operation: "DeletePost",
			id: bufferPostIds[0],
			auth: `Bearer ${accessToken}`,
		},
	]);
	expect(
		await sql("SELECT id FROM workspace WHERE id = $1", [user.workspaceId]),
	).toHaveLength(0);
	expect(
		await sql("SELECT id FROM buffer_post WHERE workspace_id = $1", [
			user.workspaceId,
		]),
	).toHaveLength(0);
});
