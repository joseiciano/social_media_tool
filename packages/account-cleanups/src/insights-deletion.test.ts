import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { startJob } from "@app/jobs";
import { claimPost, insertPost, markPublished } from "@app/scheduler";
import { fakeChannel } from "@app/scheduler/testing";
import { createTestUsers } from "@app/testing";
import { listAccountCleanups, summarizeAccountDeletion } from "@app/workspace";
import { afterAll, expect, it } from "vitest";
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

const sql = <T>(text: string, params: unknown[] = []) =>
	withStepDb(
		dbConfig,
		async () => (await getDb().query(text, params)).rows as T[],
	);

it("registers insights with no phase and no cleanup", () => {
	expect(listAccountCleanups().map((e) => e.name)).not.toContain("insights");
});

async function runDeletion(
	user: { userId: string; workspaceId: string },
	requestedAt: number,
) {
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
}

it("shows the insights line and leaves no insights row after the workflow; a second run is harmless", async () => {
	const user = await users.create("doomed");
	const ws = user.workspaceId;
	await users.inRequest(async () => {
		for (let i = 0; i < 2; i++) {
			const { channel } = await fakeChannel(ws);
			const scheduled = await insertPost({
				workspaceId: ws,
				channelId: channel.id,
				videoId: null,
				videoName: "clip.mp4",
				caption: "caption",
				options: {},
				scheduledAt: new Date(Date.now() - 86_400_000),
				submissionId: crypto.randomUUID(),
			});
			const claimed = await claimPost({
				workspaceId: ws,
				postId: scheduled.id,
				version: scheduled.version,
			});
			await markPublished({
				workspaceId: ws,
				postId: scheduled.id,
				version: claimed?.version ?? scheduled.version,
				externalPostId: `ext-${i}`,
				externalUrl: null,
				publishedVia: "api",
				now: new Date(Date.now() - 3_600_000),
			});
			await getDb().query(
				`INSERT INTO post_metric_sample (post_id, sample_key, workspace_id, channel_id, external_post_id,
					published_at, due_at, state, captured_at, views)
				VALUES ($1, '1h', $2, $3, 'ext', now(), now(), 'done', now(), 3)`,
				[scheduled.id, ws, channel.id],
			);
			await getDb().query(
				"INSERT INTO channel_metric_sample (workspace_id, channel_id, day, captured_at, followers) VALUES ($1, $2, '2026-12-20', now(), 4)",
				[ws, channel.id],
			);
			await getDb().query(
				"INSERT INTO channel_metric_plan (channel_id, workspace_id, state, due_at) VALUES ($1, $2, 'pending', now())",
				[channel.id, ws],
			);
		}
	});

	const lines = await users.inRequest(() => summarizeAccountDeletion(ws));
	expect(lines).toContain(
		"Metric history of 2 posts and 2 accounts is deleted.",
	);

	const requestedAt = Date.now();
	await sql("UPDATE workspace SET deletion_requested_at = $2 WHERE id = $1", [
		ws,
		new Date(requestedAt),
	]);
	await runDeletion(user, requestedAt);

	for (const table of [
		"post_metric_sample",
		"channel_metric_sample",
		"channel_metric_plan",
	]) {
		expect(
			await sql(`SELECT 1 FROM ${table} WHERE workspace_id = $1`, [ws]),
		).toHaveLength(0);
	}
	expect(
		await sql("SELECT id FROM workspace WHERE id = $1", [ws]),
	).toHaveLength(0);
	await runDeletion(user, requestedAt + 1);
});
