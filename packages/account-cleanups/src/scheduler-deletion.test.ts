import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { getJobStatus, startJob } from "@app/jobs";
import {
	PUBLISH_POST_JOB_TYPE,
	publishPostJobId,
	schedulePosts,
} from "@app/scheduler";
import { fakeChannel, profileOf, readyVideo } from "@app/scheduler/testing";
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

it("registers scheduler in the stop phase, before media storage", () => {
	const names = listAccountCleanups().map((e) => `${e.phase}:${e.name}`);
	expect(names).toContain("stop:scheduler");
	expect(names.indexOf("stop:scheduler")).toBeLessThan(
		names.indexOf("storage:media"),
	);
});

it("the workflow cancels three scheduled posts, leaves the publishing one to finish, and deletes the workspace after", async () => {
	const user = await users.create("doomed");
	const postIds = await users.inRequest(async () => {
		const channels = [];
		for (let i = 0; i < 4; i++) {
			channels.push((await fakeChannel(user.workspaceId)).channel);
		}
		const result = await schedulePosts(
			{
				workspaceId: user.workspaceId,
				submissionId: crypto.randomUUID(),
				profileId: await profileOf(user.workspaceId),
				videoId: await readyVideo(user.workspaceId),
				caption: "caption",
				scheduledAt: new Date(Date.now() + 600_000),
				targets: channels.map((c) => ({
					channelId: c.id,
					options: { visibility: "public" },
				})),
			},
			{ env },
		);
		return result.postIds;
	});
	const [publishing, ...scheduled] = postIds;
	await sql("UPDATE post SET status = 'publishing' WHERE id = $1", [
		publishing,
	]);

	const lines = await users.inRequest(() =>
		summarizeAccountDeletion(user.workspaceId),
	);
	expect(lines).toContain("3 scheduled posts are cancelled and never publish.");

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

	for (const postId of scheduled) {
		const status = await getJobStatus(
			PUBLISH_POST_JOB_TYPE,
			publishPostJobId(postId, 1),
		);
		expect(status.status).toBe("terminated");
	}
	expect(
		await sql("SELECT id FROM workspace WHERE id = $1", [user.workspaceId]),
	).toHaveLength(0);
	expect(
		await sql("SELECT id FROM post WHERE workspace_id = $1", [
			user.workspaceId,
		]),
	).toHaveLength(0);
});
