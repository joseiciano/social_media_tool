import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { getJobStatus, startJob } from "@app/jobs";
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
import { ScheduleRefusedError } from "./errors";
import { PUBLISH_POST_JOB_TYPE, publishPostJobId } from "./publish-job";
import { type SchedulePostsInput, schedulePosts } from "./schedule";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const CAPTION = "a very private caption qk71";
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000);

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());

async function setup(name = "alice", channels = 2) {
	const user = await users.create(name);
	return users.inRequest(async () => {
		const made = [];
		for (let i = 0; i < channels; i += 1) {
			made.push((await fakeChannel(user.workspaceId)).channel);
		}
		return {
			workspaceId: user.workspaceId,
			profileId: await profileOf(user.workspaceId),
			videoId: await readyVideo(user.workspaceId),
			channels: made,
		};
	});
}

type Ctx = Awaited<ReturnType<typeof setup>>;

const inputOf = (
	ctx: Ctx,
	patch: Partial<SchedulePostsInput> = {},
): SchedulePostsInput => ({
	workspaceId: ctx.workspaceId,
	submissionId: crypto.randomUUID(),
	profileId: ctx.profileId,
	videoId: ctx.videoId,
	caption: CAPTION,
	scheduledAt: inMinutes(10),
	targets: ctx.channels.map((channel) => ({
		channelId: channel.id,
		options: { visibility: "public" },
	})),
	...patch,
});

const countPosts = async (workspaceId: string) =>
	Number(
		(
			await getDb().query(
				"SELECT count(*) AS n FROM post WHERE workspace_id = $1",
				[workspaceId],
			)
		).rows[0]?.n,
	);

async function refusal(
	promise: Promise<unknown>,
): Promise<ScheduleRefusedError> {
	const error = await promise.then(
		() => null,
		(thrown: unknown) => thrown,
	);
	expect(error).toBeInstanceOf(ScheduleRefusedError);
	return error as ScheduleRefusedError;
}

describe("schedulePosts", () => {
	it("makes one scheduled post and one job for each account, once for a double submit", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const input = inputOf(ctx);
			const first = await schedulePosts(input, { env, requestId: "req-1" });
			expect(first.postIds).toHaveLength(2);
			const rows = (
				await getDb().query(
					"SELECT id, status, version, video_name, caption, scheduled_at, options FROM post WHERE workspace_id = $1 ORDER BY created_at",
					[ctx.workspaceId],
				)
			).rows;
			expect(rows).toHaveLength(2);
			for (const row of rows) {
				expect(row).toMatchObject({
					status: "scheduled",
					version: 1,
					video_name: "clip.mp4",
					caption: CAPTION,
					options: { visibility: "public" },
				});
				expect(new Date(row.scheduled_at).getTime()).toBe(
					input.scheduledAt.getTime(),
				);
				const status = await getJobStatus(
					PUBLISH_POST_JOB_TYPE,
					publishPostJobId(row.id, 1),
				);
				expect(status).not.toBe("not_found");
			}
			const second = await schedulePosts(input, { env });
			expect(second.postIds).toEqual(first.postIds);
			expect(await countPosts(ctx.workspaceId)).toBe(2);
		});
	});

	it("fills the missing post when a submission was half made", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const input = inputOf(ctx);
			const [one, two] = input.targets;
			if (!one || !two) throw new Error("targets");
			const first = await schedulePosts({ ...input, targets: [one] }, { env });
			const both = await schedulePosts(input, { env });
			expect(both.postIds[0]).toBe(first.postIds[0]);
			expect(both.postIds).toHaveLength(2);
			expect(await countPosts(ctx.workspaceId)).toBe(2);
		});
	});

	it("logs ids only", async () => {
		const ctx = await setup("alice", 1);
		await users.inRequest(async () => {
			const { postIds } = await schedulePosts(inputOf(ctx), {
				env,
				requestId: "req-9",
			});
			const lines = logs
				.filter((line) => line.startsWith("{"))
				.map((line) => JSON.parse(line) as Record<string, unknown>)
				.filter((line) => line.msg === "post_scheduled");
			expect(lines).toHaveLength(1);
			expect(lines[0]).toMatchObject({
				workspaceId: ctx.workspaceId,
				postId: postIds[0],
				channelId: ctx.channels[0]?.id,
				platform: "fake",
				version: 1,
				requestId: "req-9",
			});
			expect(logs.join("\n")).not.toContain(CAPTION);
		});
	});

	it("refuses with its own code and writes no row", async () => {
		const ctx = await setup();
		const bob = await setup("bob", 1);
		await users.inRequest(async () => {
			const cases: [string, SchedulePostsInput][] = [
				[
					"channel_not_found",
					inputOf(ctx, {
						targets: [{ channelId: bob.channels[0]?.id ?? "" }],
					}),
				],
				["video_not_found", inputOf(ctx, { videoId: bob.videoId })],
				["profile_not_found", inputOf(ctx, { profileId: bob.profileId })],
				[
					"time_too_soon",
					inputOf(ctx, { scheduledAt: new Date(Date.now() + 30_000) }),
				],
				[
					"time_too_far",
					inputOf(ctx, {
						scheduledAt: new Date(Date.now() + 400 * 86_400_000),
					}),
				],
				["no_targets", inputOf(ctx, { targets: [] })],
				[
					"too_many_targets",
					inputOf(ctx, {
						targets: Array.from({ length: 21 }, () => ({
							channelId: crypto.randomUUID(),
						})),
					}),
				],
				[
					"duplicate_target",
					inputOf(ctx, {
						targets: [
							{ channelId: ctx.channels[0]?.id ?? "" },
							{ channelId: ctx.channels[0]?.id ?? "" },
						],
					}),
				],
				["invalid_input", inputOf(ctx, { submissionId: "nope" })],
			];
			for (const [code, input] of cases) {
				expect((await refusal(schedulePosts(input, { env }))).code).toBe(code);
			}
			expect(await countPosts(ctx.workspaceId)).toBe(0);
			expect(await countPosts(bob.workspaceId)).toBe(0);
		});
	});

	it("refuses another workspace's data even with that workspace's own ids", async () => {
		const ctx = await setup();
		const bob = await setup("bob", 1);
		await users.inRequest(async () => {
			const error = await refusal(
				schedulePosts(
					inputOf(bob, {
						workspaceId: ctx.workspaceId,
					}),
					{ env },
				),
			);
			expect(["profile_not_found", "video_not_found"]).toContain(error.code);
			expect(await countPosts(ctx.workspaceId)).toBe(0);
			expect(await countPosts(bob.workspaceId)).toBe(0);
		});
	});

	it("refuses a video that is uploading, or of another profile, or a channel of another profile", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const other = await getDb().query(
				"INSERT INTO profile (workspace_id, name, color) VALUES ($1, 'Other', 'blue') RETURNING id",
				[ctx.workspaceId],
			);
			const otherProfile = String(other.rows[0]?.id);
			expect(
				(
					await refusal(
						schedulePosts(inputOf(ctx, { profileId: otherProfile }), { env }),
					)
				).code,
			).toBe("video_wrong_profile");
			await getDb().query("UPDATE video SET profile_id = $1 WHERE id = $2", [
				otherProfile,
				ctx.videoId,
			]);
			expect(
				(
					await refusal(
						schedulePosts(inputOf(ctx, { profileId: otherProfile }), { env }),
					)
				).code,
			).toBe("channel_wrong_profile");
			await getDb().query(
				"UPDATE video SET profile_id = $1, status = 'uploading' WHERE id = $2",
				[ctx.profileId, ctx.videoId],
			);
			expect((await refusal(schedulePosts(inputOf(ctx), { env }))).code).toBe(
				"video_not_ready",
			);
			expect(await countPosts(ctx.workspaceId)).toBe(0);
		});
	});

	it("refuses a workspace under deletion", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await getDb().query(
				"UPDATE workspace SET deletion_requested_at = now() WHERE id = $1",
				[ctx.workspaceId],
			);
			expect((await refusal(schedulePosts(inputOf(ctx), { env }))).code).toBe(
				"workspace_deleting",
			);
			expect(await countPosts(ctx.workspaceId)).toBe(0);
		});
	});

	it("refuses a provider with no adapter or not configured", async () => {
		const ctx = await setup("alice", 1);
		await users.inRequest(async () => {
			const real = await import("@app/connections");
			expect(
				(
					await refusal(
						schedulePosts(inputOf(ctx), {
							env,
							adapterOf: () => {
								throw new real.UnknownProviderError();
							},
						}),
					)
				).code,
			).toBe("provider_unavailable");
			expect(
				(
					await refusal(
						schedulePosts(inputOf(ctx), {
							env,
							adapterOf: (id, e) => ({
								...real.getAdapter(id, e),
								isConfigured: () => false,
							}),
						}),
					)
				).code,
			).toBe("provider_not_configured");
			expect(await countPosts(ctx.workspaceId)).toBe(0);
		});
	});

	it("refuses failed checks, naming each target, and writes no row", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const error = await refusal(
				schedulePosts(
					inputOf(ctx, {
						caption: "x".repeat(501),
						targets: ctx.channels.map((channel, index) => ({
							channelId: channel.id,
							options: index === 0 ? { visibility: "nope" } : {},
						})),
					}),
					{ env },
				),
			);
			expect(error.code).toBe("checks_failed");
			expect(error.failedTargets.map((t) => t.channelId)).toEqual(
				ctx.channels.map((channel) => channel.id),
			);
			expect(error.failedTargets[0]?.problems?.map((p) => p.code)).toEqual([
				"caption_too_long",
				"option_invalid",
			]);
			expect(await countPosts(ctx.workspaceId)).toBe(0);
		});
	});

	it("leaves no row when the job start fails, and keeps the posts made", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const clash = crypto.randomUUID();
			await startJob(
				PUBLISH_POST_JOB_TYPE,
				{ workspaceId: ctx.workspaceId, postId: clash, version: 1 },
				{ id: publishPostJobId(clash, 1), runAt: inMinutes(30) },
			);
			const ids = [crypto.randomUUID(), clash];
			const error = await refusal(
				schedulePosts(inputOf(ctx), {
					env,
					newPostId: () => ids.shift() ?? "",
				}),
			);
			expect(error.code).toBe("schedule_failed");
			expect(error.failedTargets.map((t) => t.channelId)).toEqual([
				ctx.channels[1]?.id,
			]);
			expect(error.postIds).toHaveLength(1);
			const rows = (
				await getDb().query("SELECT id FROM post WHERE workspace_id = $1", [
					ctx.workspaceId,
				])
			).rows;
			expect(rows.map((row) => row.id)).toEqual(error.postIds);
		});
	});
});
