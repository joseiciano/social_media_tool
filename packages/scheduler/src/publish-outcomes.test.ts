import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
	getAdapter,
	listFakeCalls,
	PermanentError,
	type ProviderAdapter,
	RetryableError,
	setFakeFaults,
} from "@app/connections";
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
import { scriptedPublish } from "../../../apps/jobs/test/test-worker";
import { fakeChannel, readyVideo } from "../testing/support";
import { getPost, insertPost, type PostRecord } from "./post-store";
import { publishPostJobId } from "./publish-job";
import { markStuckPosts } from "./stuck";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const workflows = env as unknown as Record<string, Workflow>;
const CAPTION = "an outcome caption wq77";

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => {
	vi.restoreAllMocks();
	scriptedPublish.adapter = null;
});

const parsed = () =>
	logs
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line) as Record<string, unknown>);

async function setup(scheduledAt = new Date(Date.now() - 1000)) {
	const alice = await users.create("alice");
	return users.inRequest(async () => {
		const { channel, credentialId } = await fakeChannel(alice.workspaceId);
		const videoId = await readyVideo(alice.workspaceId);
		const post = await insertPost({
			workspaceId: alice.workspaceId,
			channelId: channel.id,
			videoId,
			videoName: "clip.mp4",
			caption: CAPTION,
			options: { visibility: "public" },
			scheduledAt,
			submissionId: crypto.randomUUID(),
		});
		return {
			workspaceId: alice.workspaceId,
			channel,
			credentialId,
			post,
			videoId,
		};
	});
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function run(
	type: "publish-post" | "scripted-publish",
	post: PostRecord,
	options: { id?: string } = {},
) {
	const id =
		options.id ??
		(type === "publish-post"
			? publishPostJobId(post.id, post.version)
			: `scripted-${post.id}-v${post.version}`);
	const workflow =
		workflows[
			type === "publish-post"
				? "PUBLISH_POST_WORKFLOW"
				: "SCRIPTED_PUBLISH_WORKFLOW"
		];
	if (!workflow) throw new Error("workflow binding missing");
	await using instance = await introspectWorkflowInstance(workflow, id);
	await instance.modify(async (m) => {
		await m.disableSleeps();
		await m.disableRetryDelays();
	});
	await startJob(
		type,
		{ workspaceId: post.workspaceId, postId: post.id, version: post.version },
		{ id, runAt: post.scheduledAt },
	);
	await instance.waitForStatus("complete");
	return instance.getOutput();
}

const linksOf = async (owner: string) =>
	(
		await getDb().query(
			"SELECT id FROM video_public_link WHERE owner_key = $1",
			[owner],
		)
	).rows;

const publishCalls = (credentialId: string) =>
	listFakeCalls(env, credentialId).then((calls) =>
		calls.filter((call) => call.call === "publish"),
	);

/** Opens a public link the way an adapter does, then runs the post with the fault set. */
async function runWithFault(
	ctx: Ctx,
	fault: "retryable" | "permanent" | "reconnect" | "unknown_outcome",
) {
	await setFakeFaults(env, { publish: fault });
	return run("publish-post", ctx.post);
}

describe("publish outcomes with the Fake faults", () => {
	it("a one-time retryable fault ends published after one step retry", async () => {
		const ctx = await setup();
		await runWithFault(ctx, "retryable");
		await users.inRequest(async () => {
			expect(await getPost(ctx.workspaceId, ctx.post.id)).toMatchObject({
				status: "published",
				errorKind: null,
			});
			expect(
				(await publishCalls(ctx.credentialId)).map((c) => c.outcome),
			).toEqual(["retryable", "ok"]);
			expect(await linksOf(ctx.post.idempotencyKey)).toEqual([]);
		});
	});

	it("a permanent fault ends failed with the user message", async () => {
		const ctx = await setup();
		await runWithFault(ctx, "permanent");
		await users.inRequest(async () => {
			expect(await getPost(ctx.workspaceId, ctx.post.id)).toMatchObject({
				status: "failed",
				errorKind: "permanent",
				errorMessage: "The Fake platform refused this request.",
			});
			expect(await publishCalls(ctx.credentialId)).toHaveLength(1);
			expect(await linksOf(ctx.post.idempotencyKey)).toEqual([]);
		});
		const failed = parsed().filter((line) => line.msg === "post_failed");
		expect(failed).toHaveLength(1);
		expect(failed[0]).toMatchObject({
			postId: ctx.post.id,
			errorKind: "permanent",
			channelId: ctx.channel.id,
			platform: "fake",
		});
		expect(logs.join("\n")).not.toContain(CAPTION);
	});

	it("a reconnect fault marks the credential, names the account, and blocks the next post with no vendor call", async () => {
		const ctx = await setup();
		await runWithFault(ctx, "reconnect");
		await users.inRequest(async () => {
			expect(await getPost(ctx.workspaceId, ctx.post.id)).toMatchObject({
				status: "failed",
				errorKind: "reconnect_needed",
				errorMessage: `Sign-in expired. Reconnect Fake (${ctx.channel.handle}), then retry.`,
			});
			const credential = await getDb().query(
				"SELECT status FROM provider_credential WHERE id = $1",
				[ctx.credentialId],
			);
			expect(credential.rows[0]?.status).toBe("reconnect_needed");
			expect(await linksOf(ctx.post.idempotencyKey)).toEqual([]);
		});
		const next = await users.inRequest(() =>
			insertPost({
				workspaceId: ctx.workspaceId,
				channelId: ctx.channel.id,
				videoId: ctx.videoId,
				videoName: "clip.mp4",
				caption: CAPTION,
				options: {},
				scheduledAt: new Date(Date.now() - 1000),
				submissionId: crypto.randomUUID(),
			}),
		);
		await run("publish-post", next);
		await users.inRequest(async () => {
			expect(await getPost(ctx.workspaceId, next.id)).toMatchObject({
				status: "failed",
				errorKind: "reconnect_needed",
			});
			expect(await publishCalls(ctx.credentialId)).toHaveLength(1);
		});
	});

	it("an unknown_outcome fault ends failed after exactly one Fake publish call", async () => {
		const ctx = await setup();
		await runWithFault(ctx, "unknown_outcome");
		await users.inRequest(async () => {
			expect(await getPost(ctx.workspaceId, ctx.post.id)).toMatchObject({
				status: "failed",
				errorKind: "unknown_outcome",
				errorMessage:
					"We do not know if this post was published. Check Fake before you retry.",
			});
			expect(await publishCalls(ctx.credentialId)).toHaveLength(1);
			expect(await linksOf(ctx.post.idempotencyKey)).toEqual([]);
		});
	});
});

function scripted(publish: ProviderAdapter["publish"]): ProviderAdapter {
	return { ...getAdapter("fake", env), publish };
}

describe("publish outcomes with a scripted adapter", () => {
	it("retries a 30 second retry-after inside the step", async () => {
		const ctx = await setup();
		let runs = 0;
		scriptedPublish.adapter = scripted(async (publishCtx) => {
			const created = await publishCtx.step("create", async () => {
				runs += 1;
				if (runs === 1) {
					throw new RetryableError({ message: "busy", retryAfterSeconds: 30 });
				}
				return { id: "ok-1" };
			});
			return { externalPostId: created.id, url: null };
		});
		await run("scripted-publish", ctx.post);
		expect(runs).toBe(2);
		expect(logs.join("\n")).not.toContain("vendor_wait");
		await users.inRequest(async () => {
			expect(await getPost(ctx.workspaceId, ctx.post.id)).toMatchObject({
				status: "published",
				externalPostId: "ok-1",
			});
		});
	});

	it("sleeps for a retry-after over 600 seconds and runs the step again as #2", async () => {
		const ctx = await setup();
		let runs = 0;
		scriptedPublish.adapter = scripted(async (publishCtx) => {
			const created = await publishCtx.step("create", async () => {
				runs += 1;
				if (runs === 1) {
					throw new RetryableError({ message: "busy", retryAfterSeconds: 700 });
				}
				return { id: "ok-2" };
			});
			return { externalPostId: created.id, url: null };
		});
		await run("scripted-publish", ctx.post);
		expect(runs).toBe(2);
		const waits = parsed().filter((line) => line.msg === "vendor_wait");
		expect(waits).toHaveLength(1);
		expect(waits[0]).toMatchObject({ step: "create", seconds: 700 });
		await users.inRequest(async () => {
			expect((await getPost(ctx.workspaceId, ctx.post.id))?.status).toBe(
				"published",
			);
		});
	});

	it("ends stopped with the busy sentence after the third long wait", async () => {
		const ctx = await setup();
		let runs = 0;
		scriptedPublish.adapter = scripted(async (publishCtx) => {
			await publishCtx.step("create", async () => {
				runs += 1;
				throw new RetryableError({ message: "busy", retryAfterSeconds: 700 });
			});
			return { externalPostId: "never", url: null };
		});
		await run("scripted-publish", ctx.post);
		expect(runs).toBe(4);
		await users.inRequest(async () => {
			expect(await getPost(ctx.workspaceId, ctx.post.id)).toMatchObject({
				status: "failed",
				errorKind: "stopped",
				errorMessage: "Fake was busy for too long. Check Fake, then retry.",
			});
			expect(await linksOf(ctx.post.idempotencyKey)).toEqual([]);
		});
	});

	it("ends stopped when an untyped error outlasts the step retries", async () => {
		const ctx = await setup();
		let runs = 0;
		scriptedPublish.adapter = scripted(async (publishCtx) => {
			await publishCtx.step("create", async () => {
				runs += 1;
				throw new Error("socket reset vendor-body-zz");
			});
			return { externalPostId: "never", url: null };
		});
		await run("scripted-publish", ctx.post);
		expect(runs).toBeGreaterThan(1);
		await users.inRequest(async () => {
			const row = await getPost(ctx.workspaceId, ctx.post.id);
			expect(row).toMatchObject({
				status: "failed",
				errorKind: "stopped",
				errorMessage:
					"Publishing stopped after several tries. Fake may or may not have the post. Check Fake, then retry.",
			});
			expect(row?.errorMessage).not.toContain("vendor-body-zz");
		});
		expect(logs.join("\n")).not.toContain(CAPTION);
	});

	it("fails with video_missing when the video is gone from the library", async () => {
		const ctx = await setup();
		scriptedPublish.adapter = scripted(async (_publishCtx, input) => {
			await input.video.publicUrl();
			return { externalPostId: "never", url: null };
		});
		await users.inRequest(() =>
			getDb().query("UPDATE post SET video_id = NULL WHERE id = $1", [
				ctx.post.id,
			]),
		);
		await run("scripted-publish", ctx.post);
		await users.inRequest(async () => {
			expect(await getPost(ctx.workspaceId, ctx.post.id)).toMatchObject({
				status: "failed",
				errorKind: "video_missing",
				errorMessage: "The video is no longer in the library.",
			});
		});
	});

	it("maps a PermanentError of the video proxy to video_missing", async () => {
		const ctx = await setup();
		scriptedPublish.adapter = scripted(async (publishCtx) => {
			await publishCtx.step("create", async () => {
				throw new PermanentError({
					message: "gone",
					userMessage: "The video is no longer in the library.",
				});
			});
			return { externalPostId: "never", url: null };
		});
		await run("scripted-publish", ctx.post);
		await users.inRequest(async () => {
			expect((await getPost(ctx.workspaceId, ctx.post.id))?.errorKind).toBe(
				"video_missing",
			);
		});
	});

	it("writes nothing and releases the links when the channel is gone", async () => {
		const ctx = await setup();
		scriptedPublish.adapter = scripted(async (_publishCtx, input) => {
			await input.video.publicUrl();
			await users.inRequest(() =>
				getDb().query("DELETE FROM channel WHERE id = $1", [ctx.channel.id]),
			);
			return { externalPostId: "x", url: null };
		});
		await run("scripted-publish", ctx.post);
		await users.inRequest(async () => {
			expect(await getPost(ctx.workspaceId, ctx.post.id)).toBeNull();
			expect(await linksOf(ctx.post.idempotencyKey)).toEqual([]);
		});
	});

	it("logs post_late when the job starts more than five minutes after the time", async () => {
		const ctx = await setup(new Date(Date.now() - 10 * 60 * 1000));
		await run("publish-post", ctx.post);
		const late = parsed().filter((line) => line.msg === "post_late");
		expect(late).toHaveLength(1);
		expect(late[0]?.delayMs as number).toBeGreaterThan(5 * 60 * 1000);
		expect(late[0]).toMatchObject({ postId: ctx.post.id, platform: "fake" });
	});
});

describe("markStuckPosts", () => {
	const setPublishing = (postId: string) =>
		getDb().query("UPDATE post SET status = 'publishing' WHERE id = $1", [
			postId,
		]);
	const expectStopped = async (ctx: Ctx) => {
		const row = await getPost(ctx.workspaceId, ctx.post.id);
		expect(row).toMatchObject({
			status: "failed",
			errorKind: "stopped",
			errorMessage:
				"Publishing stopped after several tries. Fake may or may not have the post. Check Fake, then retry.",
		});
	};

	it("fails a publishing post whose instance does not exist, and releases its links", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await setPublishing(ctx.post.id);
			await getDb().query(
				"INSERT INTO video_public_link (workspace_id, video_id, owner_key, label, expires_at) SELECT workspace_id, id, $2, 'x', now() + interval '1 hour' FROM video WHERE id = $1",
				[ctx.videoId, ctx.post.idempotencyKey],
			);
			expect(await markStuckPosts(ctx.workspaceId, [ctx.post.id])).toEqual([
				ctx.post.id,
			]);
			await expectStopped(ctx);
			expect(await linksOf(ctx.post.idempotencyKey)).toEqual([]);
		});
		expect(parsed().filter((line) => line.msg === "post_stuck")).toHaveLength(
			1,
		);
	});

	it("fails a publishing post whose instance completed", async () => {
		const ctx = await setup();
		await run("publish-post", ctx.post);
		await users.inRequest(async () => {
			await getDb().query(
				"UPDATE post SET status = 'publishing', external_post_id = NULL, external_url = NULL, published_at = NULL WHERE id = $1",
				[ctx.post.id],
			);
			await markStuckPosts(ctx.workspaceId, [ctx.post.id]);
			await expectStopped(ctx);
		});
	});

	it("fails a publishing post whose instance was terminated", async () => {
		const ctx = await setup(new Date(Date.now() + 3_600_000));
		const id = publishPostJobId(ctx.post.id, ctx.post.version);
		await startJob(
			"publish-post",
			{
				workspaceId: ctx.workspaceId,
				postId: ctx.post.id,
				version: ctx.post.version,
			},
			{ id, runAt: ctx.post.scheduledAt },
		);
		const instance = await (workflows.PUBLISH_POST_WORKFLOW as Workflow).get(
			id,
		);
		await users.inRequest(async () => {
			await setPublishing(ctx.post.id);
			expect(await markStuckPosts(ctx.workspaceId, [ctx.post.id])).toEqual([]);
			await instance.terminate();
			await markStuckPosts(ctx.workspaceId, [ctx.post.id]);
			await expectStopped(ctx);
		});
	});

	it("leaves a post that finished in between, another workspace's post and a scheduled post alone", async () => {
		const ctx = await setup();
		const other = await setup();
		await run("publish-post", ctx.post);
		await users.inRequest(async () => {
			await setPublishing(other.post.id);
			expect(
				await markStuckPosts(ctx.workspaceId, [ctx.post.id, other.post.id]),
			).toEqual([]);
			expect((await getPost(ctx.workspaceId, ctx.post.id))?.status).toBe(
				"published",
			);
			expect((await getPost(other.workspaceId, other.post.id))?.status).toBe(
				"publishing",
			);
			expect(await markStuckPosts(ctx.workspaceId, [])).toEqual([]);
		});
	});

	it("checks at most 20 posts", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await setPublishing(ctx.post.id);
			const ids: string[] = Array.from({ length: 25 }, () =>
				crypto.randomUUID(),
			);
			ids.push(ctx.post.id);
			expect(await markStuckPosts(ctx.workspaceId, ids)).toEqual([]);
			expect((await getPost(ctx.workspaceId, ctx.post.id))?.status).toBe(
				"publishing",
			);
		});
	});
});
