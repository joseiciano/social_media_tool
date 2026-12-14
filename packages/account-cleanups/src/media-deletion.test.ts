import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { startJob } from "@app/jobs";
import { beginUpload } from "@app/media";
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

async function addVideo(workspaceId: string, ready: boolean): Promise<string> {
	return withStepDb(dbConfig, async () => {
		const profile = await getDb().query(
			"SELECT id FROM profile WHERE workspace_id = $1",
			[workspaceId],
		);
		const begun = await beginUpload({
			env,
			workspaceId,
			profileId: String(profile.rows[0]?.id),
			fileName: "a.mp4",
			sizeBytes: 1000,
		});
		if (ready) {
			await getDb().query(
				`UPDATE video SET status = 'ready', container = 'mp4', duration_seconds = 5, width = 640, height = 360,
				video_codec = 'h264', audio_codec = 'aac', frame_rate = 30, ready_at = now(), upload_id = NULL WHERE id = $1`,
				[begun.videoId],
			);
			await env.MEDIA.put(`${workspaceId}/videos/${begun.videoId}`, "x");
		}
		return begun.videoId;
	});
}

async function runDeletion(user: { userId: string; workspaceId: string }) {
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
	expect(await instance.getOutput()).toEqual({ ran: true });
}

const keysUnder = async (prefix: string) =>
	(await env.MEDIA.list({ prefix })).objects.map((o) => o.key);

it("registers media in the storage phase, after connections", () => {
	const names = listAccountCleanups().map((e) => `${e.phase}:${e.name}`);
	expect(names).toContain("storage:media");
	expect(names.indexOf("storage:media")).toBeGreaterThan(
		names.indexOf("revoke:connections"),
	);
});

it("the confirmation counts videos and the workflow leaves nothing under the workspace prefix", async () => {
	const user = await users.create("doomed");
	const other = await users.create("bystander");
	const w = user.workspaceId;
	await addVideo(w, true);
	await addVideo(w, true);
	const uploading = await addVideo(w, false);
	await env.MEDIA.put(`${w}/videos/${crypto.randomUUID()}`, "orphan");
	const otherVideo = await addVideo(other.workspaceId, true);

	const lines = await users.inRequest(() => summarizeAccountDeletion(w));
	expect(lines).toContain("2 videos are deleted from storage.");
	const row = await sql<{ upload_id: string }>(
		"SELECT upload_id FROM video WHERE id = $1",
		[uploading],
	);
	const uploadId = String(row[0]?.upload_id);
	const uploadKey = `${w}/videos/${uploading}`;
	await env.MEDIA.resumeMultipartUpload(uploadKey, uploadId).uploadPart(1, "x");

	await runDeletion(user);
	expect(await keysUnder(`${w}/`)).toEqual([]);
	await expect(
		env.MEDIA.resumeMultipartUpload(uploadKey, uploadId).uploadPart(1, "x"),
	).rejects.toThrow();
	expect(await keysUnder(`${other.workspaceId}/`)).toEqual([
		`${other.workspaceId}/videos/${otherVideo}`,
	]);
	expect(await sql("SELECT id FROM workspace WHERE id = $1", [w])).toHaveLength(
		0,
	);
});
