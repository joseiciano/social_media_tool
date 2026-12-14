import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { listFakeCalls } from "@app/connections";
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
import { fakeChannel, profileOf, readyVideo } from "../testing/support";
import { cancelPost } from "./cancel-post";
import {
	PostChangedError,
	PostNotCancellableError,
	RescheduleTimeError,
} from "./errors";
import { claimPost, getPost } from "./post-store";
import { PUBLISH_POST_JOB_TYPE, publishPostJobId } from "./publish-job";
import { reschedulePost } from "./reschedule-post";
import { schedulePosts } from "./schedule";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const CAPTION = "a very private caption mw40";
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const workflows = env as unknown as Record<string, Workflow>;

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());

const events = (msg: string) =>
	logs
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line) as Record<string, unknown>)
		.filter((line) => line.msg === msg);

async function scheduled(name = "alice") {
	const user = await users.create(name);
	return users.inRequest(async () => {
		const { channel, credentialId } = await fakeChannel(user.workspaceId);
		const { postIds } = await schedulePosts(
			{
				workspaceId: user.workspaceId,
				submissionId: crypto.randomUUID(),
				profileId: await profileOf(user.workspaceId),
				videoId: await readyVideo(user.workspaceId),
				caption: CAPTION,
				scheduledAt: inMinutes(10),
				targets: [{ channelId: channel.id, options: { visibility: "public" } }],
			},
			{ env },
		);
		const postId = postIds[0] ?? "";
		return { workspaceId: user.workspaceId, postId, channel, credentialId };
	});
}

const jobStatus = (postId: string, version: number) =>
	getJobStatus(PUBLISH_POST_JOB_TYPE, publishPostJobId(postId, version));

describe("cancelPost", () => {
	it("makes the row cancelled, ends the job and logs ids only", async () => {
		const ctx = await scheduled();
		await users.inRequest(async () => {
			await cancelPost(
				{ workspaceId: ctx.workspaceId, postId: ctx.postId },
				{ requestId: "req-c" },
			);
			const row = await getPost(ctx.workspaceId, ctx.postId);
			expect(row?.status).toBe("cancelled");
			expect((await jobStatus(ctx.postId, 1)).status).toBe("terminated");
			const [line] = events("post_cancelled");
			expect(line).toMatchObject({
				workspaceId: ctx.workspaceId,
				postId: ctx.postId,
				channelId: ctx.channel.id,
				platform: "fake",
				version: 1,
				jobId: publishPostJobId(ctx.postId, 1),
				requestId: "req-c",
			});
			expect(logs.join("\n")).not.toContain(CAPTION);
		});
	});

	it("refuses a publishing post with the sentence and leaves it alone", async () => {
		const ctx = await scheduled();
		await users.inRequest(async () => {
			await claimPost({
				workspaceId: ctx.workspaceId,
				postId: ctx.postId,
				version: 1,
			});
			const error = await cancelPost({
				workspaceId: ctx.workspaceId,
				postId: ctx.postId,
			}).catch((thrown: unknown) => thrown);
			expect(error).toBeInstanceOf(PostNotCancellableError);
			expect((error as Error).message).toBe(
				"This post is already publishing. It cannot be cancelled.",
			);
			expect((await getPost(ctx.workspaceId, ctx.postId))?.status).toBe(
				"publishing",
			);
		});
	});

	it("has one winner for two cancels, and for a cancel racing the claim", async () => {
		const ctx = await scheduled();
		await users.inRequest(async () => {
			const ids = { workspaceId: ctx.workspaceId, postId: ctx.postId };
			const results = await Promise.allSettled([
				cancelPost(ids),
				cancelPost(ids),
			]);
			expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
			const lost = results.find((r) => r.status === "rejected");
			expect(lost?.status === "rejected" && lost.reason).toBeInstanceOf(
				PostChangedError,
			);
		});
		const racing = await scheduled("bob");
		await users.inRequest(async () => {
			const ids = { workspaceId: racing.workspaceId, postId: racing.postId };
			const [cancel, claim] = await Promise.allSettled([
				cancelPost(ids),
				claimPost({ ...ids, version: 1 }),
			]);
			const row = await getPost(racing.workspaceId, racing.postId);
			if (cancel.status === "fulfilled") {
				expect(row?.status).toBe("cancelled");
				expect(claim.status === "fulfilled" && claim.value).toBeNull();
			} else {
				expect(row?.status).toBe("publishing");
				expect([PostChangedError, PostNotCancellableError]).toContainEqual(
					cancel.reason.constructor,
				);
			}
		});
	});

	it("keeps the cancel when the job is already gone", async () => {
		const ctx = await scheduled();
		await users.inRequest(async () => {
			await getDb().query(
				"UPDATE post SET scheduled_at = now() - interval '1 second' WHERE id = $1",
				[ctx.postId],
			);
			await cancelPost({ workspaceId: ctx.workspaceId, postId: ctx.postId });
			expect((await getPost(ctx.workspaceId, ctx.postId))?.status).toBe(
				"cancelled",
			);
		});
	});

	it("never lets a cancelled post's job reach the platform", async () => {
		const ctx = await scheduled();
		const post = await users.inRequest(async () => {
			await cancelPost({ workspaceId: ctx.workspaceId, postId: ctx.postId });
			return getPost(ctx.workspaceId, ctx.postId);
		});
		if (!post) throw new Error("post");
		const workflow = workflows.PUBLISH_POST_WORKFLOW;
		if (!workflow) throw new Error("workflow binding missing");
		const id = `${publishPostJobId(post.id, 1)}-late`;
		await using instance = await introspectWorkflowInstance(workflow, id);
		await instance.modify(async (m) => {
			await m.disableSleeps();
			await m.disableRetryDelays();
		});
		await startJob(
			PUBLISH_POST_JOB_TYPE,
			{ workspaceId: ctx.workspaceId, postId: post.id, version: 1 },
			{ id, runAt: new Date(Date.now() - 1000) },
		);
		await instance.waitForStatus("complete");
		expect(await instance.getOutput()).toEqual({ ran: false });
		await users.inRequest(async () => {
			expect(await listFakeCalls(env, ctx.credentialId)).toEqual([]);
			expect((await getPost(ctx.workspaceId, ctx.postId))?.status).toBe(
				"cancelled",
			);
		});
	});

	it("refuses another workspace's post and a bad id as a changed post", async () => {
		const alice = await scheduled("alice");
		const bob = await users.create("bob");
		await users.inRequest(async () => {
			await expect(
				cancelPost({ workspaceId: bob.workspaceId, postId: alice.postId }),
			).rejects.toBeInstanceOf(PostChangedError);
			await expect(
				cancelPost({ workspaceId: bob.workspaceId, postId: "nope" }),
			).rejects.toBeInstanceOf(PostChangedError);
			expect((await getPost(alice.workspaceId, alice.postId))?.status).toBe(
				"scheduled",
			);
			expect((await jobStatus(alice.postId, 1)).status).not.toBe("terminated");
		});
	});
});

describe("reschedulePost", () => {
	it("moves the row to the new time and version + 1 and starts the new job", async () => {
		const ctx = await scheduled();
		await users.inRequest(async () => {
			const target = inMinutes(120);
			await reschedulePost(
				{
					workspaceId: ctx.workspaceId,
					postId: ctx.postId,
					scheduledAt: target,
				},
				{ requestId: "req-r" },
			);
			const row = await getPost(ctx.workspaceId, ctx.postId);
			expect(row).toMatchObject({ status: "scheduled", version: 2 });
			expect(row?.scheduledAt.getTime()).toBe(target.getTime());
			expect((await jobStatus(ctx.postId, 2)).status).not.toBe("not_found");
			expect((await jobStatus(ctx.postId, 1)).status).not.toBe("terminated");
			const [line] = events("post_rescheduled");
			expect(line).toMatchObject({
				workspaceId: ctx.workspaceId,
				postId: ctx.postId,
				channelId: ctx.channel.id,
				platform: "fake",
				version: 2,
				jobId: publishPostJobId(ctx.postId, 2),
				requestId: "req-r",
			});
			expect(logs.join("\n")).not.toContain(CAPTION);
		});
	});

	it("allows the same instant and bumps the version", async () => {
		const ctx = await scheduled();
		await users.inRequest(async () => {
			const before = await getPost(ctx.workspaceId, ctx.postId);
			if (!before) throw new Error("post");
			await reschedulePost({
				workspaceId: ctx.workspaceId,
				postId: ctx.postId,
				scheduledAt: before.scheduledAt,
			});
			const after = await getPost(ctx.workspaceId, ctx.postId);
			expect(after?.version).toBe(2);
			expect(after?.scheduledAt.getTime()).toBe(before.scheduledAt.getTime());
		});
	});

	it("refuses a time under a minute away and over 364 days away, and changes nothing", async () => {
		const ctx = await scheduled();
		await users.inRequest(async () => {
			const ids = { workspaceId: ctx.workspaceId, postId: ctx.postId };
			const soon = await reschedulePost({
				...ids,
				scheduledAt: new Date(Date.now() + 30_000),
			}).catch((thrown: unknown) => thrown);
			expect(soon).toBeInstanceOf(RescheduleTimeError);
			expect((soon as RescheduleTimeError).code).toBe("time_too_soon");
			const far = await reschedulePost({
				...ids,
				scheduledAt: new Date(Date.now() + 365 * 86_400_000),
			}).catch((thrown: unknown) => thrown);
			expect((far as RescheduleTimeError).code).toBe("time_too_far");
			const past = await reschedulePost({
				...ids,
				scheduledAt: new Date(Date.now() - 86_400_000),
			}).catch((thrown: unknown) => thrown);
			expect((past as RescheduleTimeError).code).toBe("time_too_soon");
			expect((await getPost(ctx.workspaceId, ctx.postId))?.version).toBe(1);
		});
	});

	it("puts the old time and version back when the new job cannot start", async () => {
		const ctx = await scheduled();
		await users.inRequest(async () => {
			const before = await getPost(ctx.workspaceId, ctx.postId);
			if (!before) throw new Error("post");
			await startJob(
				PUBLISH_POST_JOB_TYPE,
				{ workspaceId: ctx.workspaceId, postId: ctx.postId, version: 2 },
				{ id: publishPostJobId(ctx.postId, 2), runAt: inMinutes(300) },
			);
			await expect(
				reschedulePost({
					workspaceId: ctx.workspaceId,
					postId: ctx.postId,
					scheduledAt: inMinutes(90),
				}),
			).rejects.toBeInstanceOf(JobAlreadyExistsError);
			const after = await getPost(ctx.workspaceId, ctx.postId);
			expect(after?.version).toBe(1);
			expect(after?.status).toBe("scheduled");
			expect(after?.scheduledAt.getTime()).toBe(before.scheduledAt.getTime());
			expect(events("post_rescheduled")).toEqual([]);
		});
	});

	it("loses to a claim and leaves the post as the job made it", async () => {
		const ctx = await scheduled();
		await users.inRequest(async () => {
			await claimPost({
				workspaceId: ctx.workspaceId,
				postId: ctx.postId,
				version: 1,
			});
			await expect(
				reschedulePost({
					workspaceId: ctx.workspaceId,
					postId: ctx.postId,
					scheduledAt: inMinutes(90),
				}),
			).rejects.toBeInstanceOf(PostChangedError);
			const row = await getPost(ctx.workspaceId, ctx.postId);
			expect(row).toMatchObject({ status: "publishing", version: 1 });
			expect((await jobStatus(ctx.postId, 2)).status).toBe("not_found");
		});
	});

	it("refuses a cancelled post and another workspace's post", async () => {
		const alice = await scheduled("alice");
		const bob = await users.create("bob");
		await users.inRequest(async () => {
			await expect(
				reschedulePost({
					workspaceId: bob.workspaceId,
					postId: alice.postId,
					scheduledAt: inMinutes(90),
				}),
			).rejects.toBeInstanceOf(PostChangedError);
			await cancelPost({
				workspaceId: alice.workspaceId,
				postId: alice.postId,
			});
			await expect(
				reschedulePost({
					workspaceId: alice.workspaceId,
					postId: alice.postId,
					scheduledAt: inMinutes(90),
				}),
			).rejects.toBeInstanceOf(PostChangedError);
			expect((await getPost(alice.workspaceId, alice.postId))?.version).toBe(1);
		});
	});

	it("makes the old job exit and lets the new version publish once", async () => {
		const ctx = await scheduled();
		await users.inRequest(() =>
			reschedulePost({
				workspaceId: ctx.workspaceId,
				postId: ctx.postId,
				scheduledAt: inMinutes(90),
			}),
		);
		const workflow = workflows.PUBLISH_POST_WORKFLOW;
		if (!workflow) throw new Error("workflow binding missing");
		const runVersion = async (version: number) => {
			const id = `${publishPostJobId(ctx.postId, version)}-due`;
			await using instance = await introspectWorkflowInstance(workflow, id);
			await instance.modify(async (m) => {
				await m.disableSleeps();
				await m.disableRetryDelays();
			});
			await startJob(
				PUBLISH_POST_JOB_TYPE,
				{ workspaceId: ctx.workspaceId, postId: ctx.postId, version },
				{ id, runAt: new Date(Date.now() - 1000) },
			);
			await instance.waitForStatus("complete");
			return instance.getOutput();
		};
		expect(await runVersion(1)).toEqual({ ran: false });
		await users.inRequest(async () => {
			expect(await listFakeCalls(env, ctx.credentialId)).toEqual([]);
		});
		expect(await runVersion(2)).toEqual({ ran: true });
		await users.inRequest(async () => {
			const publishes = (await listFakeCalls(env, ctx.credentialId)).filter(
				(call) => call.call === "publish",
			);
			expect(publishes).toHaveLength(1);
			expect((await getPost(ctx.workspaceId, ctx.postId))?.status).toBe(
				"published",
			);
		});
	});
});
