import {
	ChannelNotFoundError,
	getAdapter,
	getChannel,
	providerDisplayName,
} from "@app/connections";
import { getDb } from "@app/db";
import { scheduleJob } from "@app/jobs";
import { getVideo, VideoNotFoundError } from "@app/media";
import { z } from "zod";
import { type CheckPostInput, checkPost, parseOptions } from "./checks";
import {
	DuplicatePostError,
	type FailedTarget,
	type ScheduleRefusalCode,
	ScheduleRefusedError,
} from "./errors";
import { logPostEvent } from "./log";
import {
	deleteScheduledPost,
	getPostBySubmission,
	insertScheduledPost,
} from "./post-store";
import { PUBLISH_POST_JOB_TYPE } from "./publish-job";

export const MIN_LEAD_MS = 60_000;
export const MAX_LEAD_MS = 364 * 24 * 60 * 60 * 1000;
export const MAX_TARGETS = 20;

const SchedulePostsInput = z.object({
	workspaceId: z.uuid(),
	submissionId: z.uuid(),
	profileId: z.uuid(),
	videoId: z.uuid(),
	caption: z.string(),
	scheduledAt: z.date(),
	targets: z.array(
		z.object({ channelId: z.uuid(), options: z.unknown().optional() }),
	),
});
export type SchedulePostsInput = z.input<typeof SchedulePostsInput>;

export type SchedulePostsOptions = {
	env: Env;
	requestId?: string;
	/** Tests only: the clock, the adapter lookup and the id of each new post. */
	now?: () => Date;
	adapterOf?: typeof getAdapter;
	newPostId?: () => string;
};

function refuse(
	code: ScheduleRefusalCode,
	message: string,
	detail?: { failedTargets?: FailedTarget[]; postIds?: string[] },
): never {
	throw new ScheduleRefusedError(code, message, detail);
}

/**
 * Schedule one video to one or more accounts of a profile. Needs a database scope; the workspace id comes from the session.
 * Every refusal happens before a row is written. Then each target is its own unit: a committed insert, then the job start
 * (`scheduleJob`); a failed start deletes that row. The same `submissionId` returns the posts the first call made.
 * Returns the post ids in target order.
 */
export async function schedulePosts(
	rawInput: SchedulePostsInput,
	options: SchedulePostsOptions,
): Promise<{ postIds: string[] }> {
	const parsed = SchedulePostsInput.safeParse(rawInput);
	if (!parsed.success) {
		return refuse("invalid_input", "The post details are not valid.");
	}
	const input = parsed.data;
	const { env } = options;
	const { workspaceId, submissionId } = input;
	const adapterOf = options.adapterOf ?? getAdapter;

	if (input.targets.length === 0) {
		return refuse("no_targets", "Choose at least one account.");
	}
	if (input.targets.length > MAX_TARGETS) {
		return refuse(
			"too_many_targets",
			`Choose at most ${MAX_TARGETS} accounts at once.`,
		);
	}
	if (
		new Set(input.targets.map((target) => target.channelId)).size !==
		input.targets.length
	) {
		return refuse("duplicate_target", "Each account can be chosen once.");
	}

	const existing = await Promise.all(
		input.targets.map((target) =>
			getPostBySubmission(workspaceId, submissionId, target.channelId),
		),
	);
	if (existing.every((post) => post !== null)) {
		return { postIds: existing.flatMap((post) => (post ? [post.id] : [])) };
	}

	const madeBefore = new Map<string, string>();
	input.targets.forEach((target, index) => {
		const post = existing[index];
		if (post) madeBefore.set(target.channelId, post.id);
	});
	const missing = input.targets.filter(
		(target) => !madeBefore.has(target.channelId),
	);

	const now = (options.now ?? (() => new Date()))();
	const lead = input.scheduledAt.getTime() - now.getTime();
	if (lead < MIN_LEAD_MS) {
		return refuse("time_too_soon", "Choose a time at least a minute from now.");
	}
	if (lead > MAX_LEAD_MS) {
		return refuse("time_too_far", "Choose a time less than a year from now.");
	}

	const workspace = await getDb().query(
		"SELECT (deletion_requested_at IS NOT NULL) AS deleting FROM workspace WHERE id = $1",
		[workspaceId],
	);
	if (workspace.rows.length === 0 || workspace.rows[0]?.deleting === true) {
		return refuse(
			"workspace_deleting",
			"This account is being deleted. Nothing can be scheduled.",
		);
	}
	const profile = await getDb().query(
		"SELECT 1 FROM profile WHERE id = $1 AND workspace_id = $2",
		[input.profileId, workspaceId],
	);
	if (profile.rows.length === 0) {
		return refuse("profile_not_found", "This profile does not exist.");
	}
	let video: Awaited<ReturnType<typeof getVideo>>;
	try {
		video = await getVideo(workspaceId, input.videoId);
	} catch (error) {
		if (!(error instanceof VideoNotFoundError)) throw error;
		return refuse("video_not_found", "The video is not in the library.");
	}
	if (video.status !== "ready") {
		return refuse("video_not_ready", "The video is still uploading.");
	}
	if (video.profileId !== input.profileId) {
		return refuse(
			"video_wrong_profile",
			"The video belongs to another profile.",
		);
	}

	const validated: {
		channelId: string;
		platform: string;
		options: unknown;
	}[] = [];
	const failed: FailedTarget[] = [];
	for (const target of missing) {
		let channel: Awaited<ReturnType<typeof getChannel>>;
		try {
			channel = await getChannel(workspaceId, target.channelId);
		} catch (error) {
			if (!(error instanceof ChannelNotFoundError)) throw error;
			return refuse("channel_not_found", "An account is not connected.");
		}
		if (channel.profileId !== input.profileId) {
			return refuse(
				"channel_wrong_profile",
				"An account belongs to another profile.",
			);
		}
		const name = providerDisplayName(channel.platform);
		let adapter: ReturnType<typeof getAdapter>;
		try {
			adapter = adapterOf(channel.provider, env);
		} catch {
			return refuse("provider_unavailable", `${name} is not available.`);
		}
		if (!adapter.isConfigured(env)) {
			return refuse(
				"provider_not_configured",
				`${name} is not set up on this server.`,
			);
		}
		const checkInput: CheckPostInput = {
			env,
			workspaceId,
			channelId: target.channelId,
			videoId: input.videoId,
			caption: input.caption,
			options: target.options ?? {},
			adapterOf,
		};
		const result = await checkPost(checkInput);
		if (!result.ok) {
			failed.push({
				channelId: target.channelId,
				code: "checks_failed",
				problems: result.problems,
			});
			continue;
		}
		const stored = parseOptions(
			adapter,
			channel.platform,
			target.options ?? {},
		);
		validated.push({
			channelId: target.channelId,
			platform: channel.platform,
			options: stored.ok ? stored.data : {},
		});
	}
	if (failed.length > 0) {
		return refuse(
			"checks_failed",
			failed.flatMap((f) => f.problems ?? []).map((p) => p.message)[0] ??
				"The checks failed.",
			{ failedTargets: failed },
		);
	}

	const madeNow = new Map<string, string>();
	const failedStarts: FailedTarget[] = [];
	for (const target of validated) {
		const postId = (options.newPostId ?? (() => crypto.randomUUID()))();
		const version = 1;
		try {
			await scheduleJob({
				type: PUBLISH_POST_JOB_TYPE,
				id: `publish-${postId}-v${version}`,
				payload: { workspaceId, postId, version },
				runAt: input.scheduledAt,
				writeRow: async () => {
					const row = await insertScheduledPost({
						id: postId,
						workspaceId,
						channelId: target.channelId,
						videoId: input.videoId,
						caption: input.caption,
						options: target.options,
						scheduledAt: input.scheduledAt,
						submissionId,
					});
					if (!row) {
						throw new ScheduleRefusedError(
							"target_changed",
							"The video or the account changed. Check them and try again.",
						);
					}
				},
				undoRow: () => deleteScheduledPost({ workspaceId, postId, version }),
			});
			madeNow.set(target.channelId, postId);
			logPostEvent("post_scheduled", {
				workspaceId,
				postId,
				channelId: target.channelId,
				platform: target.platform,
				version,
				...(options.requestId ? { requestId: options.requestId } : {}),
			});
		} catch (error) {
			if (error instanceof DuplicatePostError) {
				const post = await getPostBySubmission(
					workspaceId,
					submissionId,
					target.channelId,
				);
				if (post) {
					madeNow.set(target.channelId, post.id);
				} else {
					failedStarts.push({
						channelId: target.channelId,
						code: "schedule_failed",
					});
				}
				continue;
			}
			failedStarts.push({
				channelId: target.channelId,
				code:
					error instanceof ScheduleRefusedError
						? error.code
						: "schedule_failed",
			});
		}
	}
	const postIds = input.targets.flatMap((target) => {
		const id =
			madeBefore.get(target.channelId) ?? madeNow.get(target.channelId);
		return id ? [id] : [];
	});
	if (failedStarts.length > 0) {
		return refuse(
			"schedule_failed",
			"Some posts could not be scheduled. Try those accounts again.",
			{ failedTargets: failedStarts, postIds },
		);
	}
	return { postIds };
}
