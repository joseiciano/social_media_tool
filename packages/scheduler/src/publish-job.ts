import {
	bindPublishCtx,
	ChannelNotFoundError,
	createKeyRing,
	getAdapter,
	getChannel,
	type PlatformId,
	providerDisplayName,
	ReconnectNeededError,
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
	type FailedOutcome,
	outcomeOf,
	VIDEO_MISSING_OUTCOME,
} from "./outcome";
import {
	claimPost,
	getPost,
	isPostCurrent,
	markFailed,
	markPublished,
	type PostErrorKind,
	type PostRecord,
} from "./post-store";
import { createVideoProxy, linkLabelFor } from "./video-proxy";

export const PUBLISH_POST_JOB_TYPE = "publish-post";

/** A job that starts later than this after `scheduled_at` logs `post_late`. */
const LATE_AFTER_MS = 5 * 60 * 1000;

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
			platform: PlatformId;
			handle: string;
			publishVia: "api" | "buffer";
			delayMs: number;
	  };

async function keyRingOf(env: Env) {
	const previous = (env as Env & { TOKEN_ENCRYPTION_KEY_PREVIOUS?: string })
		.TOKEN_ENCRYPTION_KEY_PREVIOUS;
	return createKeyRing({
		current: env.TOKEN_ENCRYPTION_KEY,
		...(previous ? { previous } : {}),
	});
}

type Published = { externalPostId: string; url: string | null };

/** What `finish` writes. Plain data: it is a step input and result. */
type EndState =
	| ({ kind: "published" } & Published)
	| ({ kind: "failed" } & FailedOutcome);

/** A failure is typed only when the error leaves a step; the body never trusts a vendor message. */
type SignIn = { ok: true } | { ok: false; gone: boolean };

/**
 * The publish run. `adapterOf` is injectable so a test can pass a scripted adapter, as
 * `refreshForExpiry` does. Steps: `claim`, `check`, `sign-in`, the adapter's own steps, `finish`.
 * `freshCredential` on the publish context reads the credential again for a later vendor step, each
 * call in its own short DB scope. The credential lives in the job body only: it is never a step result, a payload field or a log field.
 * Every end goes through one `finish` step: the end state and the release of the public links.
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
					handle: channel.handle,
					publishVia: channel.publishVia,
					delayMs: Date.now() - post.scheduledAt.getTime(),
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
	if (claim.delayMs > LATE_AFTER_MS) {
		logPostEvent("post_late", { ...logIds, delayMs: claim.delayMs });
	}
	const platformName = providerDisplayName(claim.platform);
	const outcomeContext = { platformName, handle: claim.handle };
	const finish = (end: EndState) =>
		finishPost(
			ctx,
			db,
			{
				payload,
				idempotencyKey,
				channelId,
				publishVia: claim.publishVia,
				logIds,
			},
			end,
		);

	if (videoId === null) {
		await finish({ kind: "failed", ...VIDEO_MISSING_OUTCOME });
		return;
	}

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

	const signedIn = await ctx.step(
		"sign-in",
		(): Promise<SignIn> =>
			withStepDb(db, async () => {
				try {
					await withChannelCredential(
						deps,
						channelId,
						workspaceId,
						async () => ({
							signedIn: true,
						}),
					);
					return { ok: true };
				} catch (error) {
					if (error instanceof ReconnectNeededError) {
						return { ok: false, gone: false };
					}
					if (error instanceof ChannelNotFoundError) {
						return { ok: false, gone: true };
					}
					throw error;
				}
			}),
	);
	if (!signedIn.ok) {
		await finish({
			kind: "failed",
			...outcomeOf(
				signedIn.gone
					? new Error("channel gone")
					: new ReconnectNeededError({ message: "sign-in" }),
				outcomeContext,
			),
		});
		return;
	}

	let end: EndState;
	try {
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
		const post = await withStepDb(db, () => getPost(workspaceId, postId));
		if (!post) return;
		const video = await createVideoProxy({
			env,
			db,
			workspaceId,
			videoId,
			linkOwner: idempotencyKey,
			linkLabel: linkLabelFor(platformName, channel.publishVia),
		});
		const result = await adapter.publish(
			bindPublishCtx(adapterCtx, jobWithDb, {
				deps,
				channelId,
				workspaceId,
				inScope: (fn) => withStepDb(db, fn),
			}),
			{
				channel,
				video,
				caption: post.caption,
				options: post.options,
				idempotencyKey,
			},
			cred,
		);
		end = {
			kind: "published",
			externalPostId: result.externalPostId,
			url: result.url,
		};
	} catch (error) {
		end = { kind: "failed", ...outcomeOf(error, outcomeContext) };
	}
	await finish(end);
}

type FinishInput = {
	payload: PublishPostPayload;
	idempotencyKey: string;
	channelId: string;
	publishVia: "api" | "buffer";
	logIds: Parameters<typeof logPostEvent>[1];
};

/**
 * The one end step. Writes the end state, marks the credential on a rejected sign-in, and releases the
 * public links of the post for every outcome. A rerun changes nothing: the guarded update finds the same
 * end state, and a delete of no links is a no-op. When the post is gone (its channel was deleted), nothing
 * is written and only the links are released.
 */
async function finishPost(
	ctx: JobContext,
	db: DbConfig,
	input: FinishInput,
	end: EndState,
): Promise<void> {
	const { workspaceId, postId, version } = input.payload;
	const { logIds, idempotencyKey, channelId, publishVia } = input;
	await ctx.step("finish", () =>
		withStepDb(db, async () => {
			if (end.kind === "failed" && end.reconnect) {
				await markCredentialRejected(ctx, workspaceId, channelId);
			}
			try {
				if (end.kind === "published") {
					await markPublished({
						workspaceId,
						postId,
						version,
						externalPostId: end.externalPostId,
						externalUrl: end.url,
						publishedVia: publishVia,
					});
				} else {
					await markFailed({
						workspaceId,
						postId,
						version,
						errorKind: end.errorKind,
						errorMessage: end.errorMessage,
					});
				}
				logPostEvent(
					end.kind === "published" ? "post_published" : "post_failed",
					end.kind === "published"
						? logIds
						: { ...logIds, errorKind: end.errorKind },
				);
			} catch (error) {
				if (!(error instanceof PostChangedError)) throw error;
				// A retried step finds the post already at this end state; a deleted post has nothing to write.
				const current = await getPost(workspaceId, postId);
				if (current && !holdsEndState(current, end)) throw error;
			}
			const count = await releasePublicLinks({
				workspaceId,
				linkOwner: idempotencyKey,
				jobId: ctx.jobId,
			});
			logPostEvent("post_links_released", { ...logIds, count });
			return { outcome: end.kind };
		}),
	);
}

function holdsEndState(current: PostRecord, end: EndState): boolean {
	if (end.kind === "published") {
		return (
			current.status === "published" &&
			current.externalPostId === end.externalPostId
		);
	}
	return current.status === "failed" && current.errorKind === end.errorKind;
}

/** `withChannelCredential` with a callback that throws the vendor's rejection: it marks the credential `reconnect_needed`. */
async function markCredentialRejected(
	ctx: JobContext,
	workspaceId: string,
	channelId: string,
): Promise<void> {
	const deps = {
		env: ctx.env,
		keyRing: await keyRingOf(ctx.env),
		jobId: ctx.jobId,
	};
	try {
		await withChannelCredential(deps, channelId, workspaceId, async () => {
			throw new ReconnectNeededError({
				message: "The platform rejected the sign-in.",
			});
		});
	} catch (error) {
		if (error instanceof ReconnectNeededError) return;
		if (error instanceof ChannelNotFoundError) return;
		throw error;
	}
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
