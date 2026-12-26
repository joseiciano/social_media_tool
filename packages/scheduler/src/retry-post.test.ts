import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { listFakeCalls, setFakeFaults } from "@app/connections";
import { getDb } from "@app/db";
import { getJobStatus, JobAlreadyExistsError, startJob } from "@app/jobs";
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
import { fakeChannel, readyVideo } from "../testing/support";
import { PostChangedError, RetryRefusedError } from "./errors";
import {
	claimPost,
	getPost,
	insertPost,
	markFailed,
	type PostErrorKind,
} from "./post-store";
import { PUBLISH_POST_JOB_TYPE, publishPostJobId } from "./publish-job";
import { retryPost } from "./retry-post";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const CAPTION = "a retry caption zk31";
const workflows = env as unknown as Record<string, Workflow>;

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(async () => {
	vi.restoreAllMocks();
	await setFakeFaults(env, { publish: "ok" });
});

const events = (msg: string) =>
	logs
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line) as Record<string, unknown>)
		.filter((line) => line.msg === msg);

/** A post that went through one failed attempt with the given end kind. */
async function failedPost(
	errorKind: PostErrorKind = "permanent",
	name = "alice",
	options: unknown = { visibility: "public" },
) {
	const user = await users.create(name);
	return users.inRequest(async () => {
		const { channel, credentialId } = await fakeChannel(user.workspaceId);
		const videoId = await readyVideo(user.workspaceId);
		const inserted = await insertPost({
			workspaceId: user.workspaceId,
			channelId: channel.id,
			videoId,
			videoName: "clip.mp4",
			caption: CAPTION,
			options,
			scheduledAt: new Date(Date.now() - 60_000),
			submissionId: crypto.randomUUID(),
		});
		const ids = {
			workspaceId: user.workspaceId,
			postId: inserted.id,
			version: 1,
		};
		await claimPost(ids);
		const post = await markFailed({
			...ids,
			errorKind,
			errorMessage: "It failed before.",
		});
		return {
			workspaceId: user.workspaceId,
			channel,
			credentialId,
			videoId,
			post,
		};
	});
}

const idsOf = (ctx: { workspaceId: string; post: { id: string } }) => ({
	workspaceId: ctx.workspaceId,
	postId: ctx.post.id,
});

describe("retryPost", () => {
	it("publishes a failed post once more with the same key and attempts 2", async () => {
		const ctx = await failedPost();
		const workflow = workflows.PUBLISH_POST_WORKFLOW;
		if (!workflow) throw new Error("workflow binding missing");
		await using instance = await introspectWorkflowInstance(
			workflow,
			publishPostJobId(ctx.post.id, 2),
		);
		await instance.modify(async (m) => {
			await m.disableSleeps();
			await m.disableRetryDelays();
		});
		await users.inRequest(async () => {
			await retryPost(idsOf(ctx), { env, requestId: "req-t" });
			const queued = await getPost(ctx.workspaceId, ctx.post.id);
			expect(queued).toMatchObject({
				status: "scheduled",
				version: 2,
				errorKind: null,
				errorMessage: null,
				attempts: 1,
				idempotencyKey: ctx.post.idempotencyKey,
			});
		});
		await instance.waitForStatus("complete");
		await users.inRequest(async () => {
			expect(await getPost(ctx.workspaceId, ctx.post.id)).toMatchObject({
				status: "published",
				attempts: 2,
				idempotencyKey: ctx.post.idempotencyKey,
			});
			const calls = (await listFakeCalls(env, ctx.credentialId)).filter(
				(call) => call.call === "publish",
			);
			expect(calls).toHaveLength(1);
			const [line] = events("post_retried");
			expect(line).toMatchObject({
				workspaceId: ctx.workspaceId,
				postId: ctx.post.id,
				channelId: ctx.channel.id,
				platform: "fake",
				version: 2,
				attempts: 1,
				jobId: publishPostJobId(ctx.post.id, 2),
				requestId: "req-t",
			});
			expect(logs.join("\n")).not.toContain(CAPTION);
		});
	});

	it("refuses a post that is not failed", async () => {
		const ctx = await failedPost();
		await users.inRequest(async () => {
			await getDb().query(
				"UPDATE post SET status = 'scheduled' WHERE id = $1",
				[ctx.post.id],
			);
			await expect(retryPost(idsOf(ctx), { env })).rejects.toBeInstanceOf(
				PostChangedError,
			);
			for (const status of ["published", "cancelled", "publishing"]) {
				await getDb().query(
					"UPDATE post SET status = $2, error_kind = NULL, error_message = NULL, external_post_id = 'x', published_at = now() WHERE id = $1",
					[ctx.post.id, status],
				);
				await expect(retryPost(idsOf(ctx), { env })).rejects.toBeInstanceOf(
					PostChangedError,
				);
			}
		});
	});

	it.each(["unknown_outcome", "stopped"] as const)(
		"needs confirmUnknown for %s and changes nothing without it",
		async (kind) => {
			const ctx = await failedPost(kind);
			await users.inRequest(async () => {
				for (const confirmUnknown of [undefined, false]) {
					const error = await retryPost(
						{ ...idsOf(ctx), confirmUnknown },
						{ env },
					).catch((thrown: unknown) => thrown);
					expect(error).toBeInstanceOf(RetryRefusedError);
					expect((error as RetryRefusedError).code).toBe(
						"confirmation_required",
					);
					expect((error as Error).message).toBe(
						"We do not know if this post was published. Check Fake before you retry.",
					);
				}
				expect(await getPost(ctx.workspaceId, ctx.post.id)).toMatchObject({
					status: "failed",
					version: 1,
					errorKind: kind,
				});
				await retryPost({ ...idsOf(ctx), confirmUnknown: true }, { env });
				expect(await getPost(ctx.workspaceId, ctx.post.id)).toMatchObject({
					status: "scheduled",
					version: 2,
				});
			});
		},
	);

	it("does not ask to confirm a plain failure", async () => {
		const ctx = await failedPost("check_failed");
		await users.inRequest(async () => {
			await retryPost(idsOf(ctx), { env });
			expect((await getPost(ctx.workspaceId, ctx.post.id))?.status).toBe(
				"scheduled",
			);
		});
	});

	it("is blocked while the sign-in needs renewing", async () => {
		const ctx = await failedPost("unknown_outcome");
		await users.inRequest(async () => {
			await getDb().query(
				"UPDATE provider_credential SET status = 'reconnect_needed' WHERE id = $1",
				[ctx.credentialId],
			);
			const error = await retryPost(
				{ ...idsOf(ctx), confirmUnknown: true },
				{ env },
			).catch((thrown: unknown) => thrown);
			expect(error).toBeInstanceOf(RetryRefusedError);
			expect((error as RetryRefusedError).code).toBe("reconnect_needed");
			expect((error as Error).message).toBe(
				`Reconnect Fake (${ctx.channel.handle}) first.`,
			);
			expect((await getPost(ctx.workspaceId, ctx.post.id))?.version).toBe(1);
		});
	});

	it("is blocked when the video is gone", async () => {
		const ctx = await failedPost();
		await users.inRequest(async () => {
			await getDb().query("DELETE FROM video WHERE id = $1", [ctx.videoId]);
			const error = await retryPost(idsOf(ctx), { env }).catch(
				(thrown: unknown) => thrown,
			);
			expect(error).toBeInstanceOf(RetryRefusedError);
			expect((error as RetryRefusedError).code).toBe("video_missing");
			expect((error as Error).message).toBe(
				"The video is no longer in the library.",
			);
			expect((await getPost(ctx.workspaceId, ctx.post.id))?.status).toBe(
				"failed",
			);
		});
	});

	it("returns a check problem and changes nothing", async () => {
		const ctx = await failedPost("permanent", "alice", { visibility: "bogus" });
		await users.inRequest(async () => {
			const error = await retryPost(idsOf(ctx), { env }).catch(
				(thrown: unknown) => thrown,
			);
			expect(error).toBeInstanceOf(RetryRefusedError);
			expect((error as RetryRefusedError).code).toBe("check_failed");
			expect(await getPost(ctx.workspaceId, ctx.post.id)).toMatchObject({
				status: "failed",
				version: 1,
				errorKind: "permanent",
			});
			expect(events("post_retried")).toEqual([]);
		});
	});

	it("puts the failure back when the new job cannot start", async () => {
		const ctx = await failedPost("unknown_outcome");
		await users.inRequest(async () => {
			await startJob(
				PUBLISH_POST_JOB_TYPE,
				{ workspaceId: ctx.workspaceId, postId: ctx.post.id, version: 2 },
				{
					id: publishPostJobId(ctx.post.id, 2),
					runAt: new Date(Date.now() + 3_600_000),
				},
			);
			await expect(
				retryPost({ ...idsOf(ctx), confirmUnknown: true }, { env }),
			).rejects.toBeInstanceOf(JobAlreadyExistsError);
			expect(await getPost(ctx.workspaceId, ctx.post.id)).toMatchObject({
				status: "failed",
				version: 1,
				errorKind: "unknown_outcome",
				errorMessage: "It failed before.",
				attempts: 1,
			});
			expect(events("post_retried")).toEqual([]);
		});
	});

	it("has one winner for two retries", async () => {
		const ctx = await failedPost();
		await users.inRequest(async () => {
			const results = await Promise.allSettled([
				retryPost(idsOf(ctx), { env }),
				retryPost(idsOf(ctx), { env }),
			]);
			expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
			expect((await getPost(ctx.workspaceId, ctx.post.id))?.version).toBe(2);
			expect(
				(
					await getJobStatus(
						PUBLISH_POST_JOB_TYPE,
						publishPostJobId(ctx.post.id, 2),
					)
				).status,
			).not.toBe("not_found");
		});
	});

	it("refuses another workspace's post and a bad id", async () => {
		const alice = await failedPost("permanent", "alice");
		const bob = await users.create("bob");
		await users.inRequest(async () => {
			await expect(
				retryPost(
					{ workspaceId: bob.workspaceId, postId: alice.post.id },
					{ env },
				),
			).rejects.toBeInstanceOf(PostChangedError);
			await expect(
				retryPost({ workspaceId: bob.workspaceId, postId: "nope" }, { env }),
			).rejects.toBeInstanceOf(PostChangedError);
			expect((await getPost(alice.workspaceId, alice.post.id))?.status).toBe(
				"failed",
			);
		});
	});
});
