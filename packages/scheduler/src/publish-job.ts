import {
	bindPublishCtx,
	createKeyRing,
	getAdapter,
	getChannel,
	providerDisplayName,
	type VendorStepJob,
	withChannelCredential,
} from "@app/connections";
import { type DbConfig, withStepDb } from "@app/db";
import { defineJob, type JobContext } from "@app/jobs";
import { releasePublicLinks } from "@app/media";
import { z } from "zod";
import { checkPost } from "./checks";
import { PostChangedError } from "./errors";
import { logPostEvent } from "./log";
import {
	claimPost,
	getPost,
	isPostCurrent,
	markFailed,
	markPublished,
	type PostErrorKind,
} from "./post-store";
import { createVideoProxy, linkLabelFor } from "./video-proxy";

export const PUBLISH_POST_JOB_TYPE = "publish-post";

export const PublishPostPayload = z.object({
	workspaceId: z.uuid(),
	postId: z.uuid(),
	version: z.number().int().min(1),
});
export type PublishPostPayload = z.infer<typeof PublishPostPayload>;

/** Instance id of one post version: `publish-<postId>-v<version>`. */
export function publishPostJobId(postId: string, version: number): string {
	return `publish-${postId}-v${version}`;
}

const dbConfig = (env: Env): DbConfig => ({
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
});

type Claimed =
	| { claimed: false }
	| {
			claimed: true;
			channelId: string;
			videoId: string | null;
			idempotencyKey: string;
			platform: string;
	  };

async function keyRingOf(env: Env) {
	const previous = (env as Env & { TOKEN_ENCRYPTION_KEY_PREVIOUS?: string })
		.TOKEN_ENCRYPTION_KEY_PREVIOUS;
	return createKeyRing({
		current: env.TOKEN_ENCRYPTION_KEY,
		...(previous ? { previous } : {}),
	});
}

/**
 * The publish run. `adapterOf` is injectable so a test can pass a scripted adapter, as
 * `refreshForExpiry` does. Steps: `claim`, `sign-in`, the adapter's own steps, `finish`.
 * The credential lives in the job body only: it is never a step result, a payload field or a log field.
 */
export async function runPublish(
	payload: PublishPostPayload,
	ctx: JobContext,
	adapterOf: typeof getAdapter = getAdapter,
): Promise<void> {
	const { env, jobId } = ctx;
	const { workspaceId, postId, version } = payload;
	const db = dbConfig(env);

	const claim = await ctx.step(
		"claim",
		(): Promise<Claimed> =>
			withStepDb(db, async () => {
				const post = await claimPost({ workspaceId, postId, version });
				if (!post) return { claimed: false };
				const channel = await getChannel(workspaceId, post.channelId);
				return {
					claimed: true,
					channelId: post.channelId,
					videoId: post.videoId,
					idempotencyKey: post.idempotencyKey,
					platform: channel.platform,
				};
			}),
	);
	if (!claim.claimed) return;
	const { channelId, videoId, idempotencyKey } = claim;
	const logIds = {
		workspaceId,
		postId,
		channelId,
		platform: claim.platform,
		version,
		jobId,
	};
	logPostEvent("post_claimed", logIds);

	const checked = await ctx.step(
		"check",
		(): Promise<CheckStep> =>
			withStepDb(db, async () => {
				const post = await getPost(workspaceId, postId);
				if (!post || post.videoId === null) return { ok: true, problems: [] };
				return checkPost({
					env,
					workspaceId,
					channelId,
					videoId: post.videoId,
					caption: post.caption,
					options: post.options,
					adapterOf,
				});
			}),
	);
	if (!checked.ok) {
		await failCheck(ctx, db, payload, logIds, checked.problems);
		return;
	}

	const keyRing = await keyRingOf(env);
	const deps = { env, keyRing, jobId };

	await ctx.step("sign-in", () =>
		withStepDb(db, () =>
			withChannelCredential(deps, channelId, workspaceId, async () => ({
				signedIn: true,
			})),
		),
	);

	const session = await withStepDb(db, () =>
		withChannelCredential(
			deps,
			channelId,
			workspaceId,
			async (_adapter, cred, channel, adapterCtx) => ({
				cred,
				channel,
				adapterCtx,
			}),
		),
	);
	const { cred, channel, adapterCtx } = session;
	const adapter = adapterOf(channel.provider, env);

	const jobWithDb: VendorStepJob = {
		step: (name, callback, overrides) =>
			ctx.step(name, () => withStepDb(db, callback), overrides),
		sleep: ctx.sleep,
		log: ctx.log,
	};
	const platformName = providerDisplayName(channel.platform);
	const post = await withStepDb(db, () => getPost(workspaceId, postId));
	if (!post) return;
	const video = await createVideoProxy({
		env,
		db,
		workspaceId,
		videoId: requireVideoId(videoId),
		linkOwner: idempotencyKey,
		linkLabel: linkLabelFor(platformName, channel.publishVia),
	});
	const result = await adapter.publish(
		bindPublishCtx(adapterCtx, jobWithDb),
		{
			channel,
			video,
			caption: post.caption,
			options: post.options,
			idempotencyKey,
		},
		cred,
	);

	await ctx.step("finish", () =>
		withStepDb(db, async () => {
			try {
				await markPublished({
					workspaceId,
					postId,
					version,
					externalPostId: result.externalPostId,
					externalUrl: result.url,
				});
			} catch (error) {
				// A retried step finds the post already published with this id.
				const current = await getPost(workspaceId, postId);
				const same =
					current?.status === "published" &&
					current.externalPostId === result.externalPostId;
				if (!(error instanceof PostChangedError) || !same) throw error;
			}
			logPostEvent("post_published", logIds);
			const count = await releasePublicLinks({
				workspaceId,
				linkOwner: idempotencyKey,
				jobId,
			});
			logPostEvent("post_links_released", { ...logIds, count });
			return { outcome: "published" };
		}),
	);
}

type CheckStep = { ok: boolean; problems: { code: string; message: string }[] };

/** Ends the post as `failed` with the problems' sentences. No platform call was made. */
async function failCheck(
	ctx: JobContext,
	db: DbConfig,
	payload: PublishPostPayload,
	logIds: Parameters<typeof logPostEvent>[1],
	problems: CheckStep["problems"],
): Promise<void> {
	const { workspaceId, postId, version } = payload;
	const errorKind: PostErrorKind = problems.some(
		(problem) => problem.code === "reconnect_needed",
	)
		? "reconnect_needed"
		: "check_failed";
	const errorMessage = problems.map((problem) => problem.message).join(" ");
	await ctx.step("finish", () =>
		withStepDb(db, async () => {
			try {
				await markFailed({
					workspaceId,
					postId,
					version,
					errorKind,
					errorMessage,
				});
			} catch (error) {
				const current = await getPost(workspaceId, postId);
				if (
					!(error instanceof PostChangedError) ||
					current?.status !== "failed"
				) {
					throw error;
				}
			}
			logPostEvent("post_checked_failed", logIds);
			return { outcome: "failed" };
		}),
	);
}

function requireVideoId(videoId: string | null): string {
	if (videoId === null) {
		throw new Error("The post has no video.");
	}
	return videoId;
}

/** Builds a publish job. The real one is `publishPostJob`; tests pass another `type` and a scripted `adapterOf`. */
export function createPublishJob(options?: {
	type?: string;
	adapterOf?: typeof getAdapter;
}) {
	return defineJob({
		type: options?.type ?? PUBLISH_POST_JOB_TYPE,
		schema: PublishPostPayload,
		workspaceIdOf: (payload) => payload.workspaceId,
		isCurrent: (payload, ctx) =>
			withStepDb(dbConfig(ctx.env), () =>
				isPostCurrent(payload.workspaceId, payload.postId, payload.version),
			),
		run: (payload, ctx) => runPublish(payload, ctx, options?.adapterOf),
	});
}

export const publishPostJob = createPublishJob();
