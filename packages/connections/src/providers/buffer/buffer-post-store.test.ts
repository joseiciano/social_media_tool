import { env } from "cloudflare:workers";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import {
	getBufferPost,
	insertBufferPost,
	listPendingBufferPosts,
	setBufferPostStatus,
} from "./buffer-post-store";
import { seedPublishTarget } from "./test-support";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

describe("buffer_post store", () => {
	it("records a pending post and moves it to sent, only inside its workspace", async () => {
		await users.inRequest(async () => {
			const a = await seedPublishTarget(users);
			const b = await seedPublishTarget(users);
			const record = (target: typeof a, bufferPostId: string) =>
				insertBufferPost({
					workspaceId: target.workspaceId,
					channelId: target.channel.id,
					credentialId: target.cred.credentialId,
					bufferPostId,
				});
			await record(a, "post-a1");
			await record(a, "post-a1");
			await record(a, "post-a2");
			await record(b, "post-a1");

			expect(
				(await listPendingBufferPosts(a.workspaceId)).map(
					(row) => row.bufferPostId,
				),
			).toEqual(["post-a1", "post-a2"]);
			expect(await getBufferPost(a.workspaceId, "post-a1")).toMatchObject({
				workspaceId: a.workspaceId,
				channelId: a.channel.id,
				credentialId: a.cred.credentialId,
				status: "pending",
			});

			expect(
				await setBufferPostStatus({
					workspaceId: b.workspaceId,
					bufferPostId: "post-a2",
					status: "sent",
				}),
			).toBe(false);
			expect((await getBufferPost(a.workspaceId, "post-a2"))?.status).toBe(
				"pending",
			);
			expect(
				await setBufferPostStatus({
					workspaceId: a.workspaceId,
					bufferPostId: "post-a2",
					status: "sent",
				}),
			).toBe(true);
			expect(
				(await listPendingBufferPosts(a.workspaceId)).map(
					(row) => row.bufferPostId,
				),
			).toEqual(["post-a1"]);
			expect((await getBufferPost(b.workspaceId, "post-a1"))?.status).toBe(
				"pending",
			);
		});
	});

	it("keeps the row with an empty channel when the channel goes away", async () => {
		await users.inRequest(async () => {
			const target = await seedPublishTarget(users);
			await insertBufferPost({
				workspaceId: target.workspaceId,
				channelId: target.channel.id,
				credentialId: target.cred.credentialId,
				bufferPostId: "post-orphan",
			});
			const { getDb } = await import("@app/db");
			await getDb().query("DELETE FROM channel WHERE id = $1", [
				target.channel.id,
			]);
			expect(
				await getBufferPost(target.workspaceId, "post-orphan"),
			).toMatchObject({
				channelId: null,
				credentialId: target.cred.credentialId,
			});
		});
	});
});
