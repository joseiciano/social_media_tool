import {
	ChannelNotFoundError,
	getAdapter,
	getChannel,
	type PlatformId,
} from "@app/connections";
import { type DbConfig, withStepDb } from "@app/db";
import { defineJob, type JobContext } from "@app/jobs";
import { z } from "zod";
import { logMetricsEvent } from "./log";
import { type BlockReason, readMetrics } from "./read-metrics";
import {
	finishPostSample,
	getCurrentPostSample,
	isPostSampleCurrent,
	type PostReading,
} from "./sample-store";
import { SAMPLE_KEYS, type SampleKey } from "./sync-plan";

export const POST_METRICS_JOB_TYPE = "post-metrics";

export const PostMetricsPayload = z.object({
	workspaceId: z.uuid(),
	postId: z.uuid(),
	sampleKey: z.enum(SAMPLE_KEYS),
	attempt: z.number().int().min(0),
});
export type PostMetricsPayload = z.infer<typeof PostMetricsPayload>;

/** Instance id of one post reading: `post-metrics-<postId>-<sampleKey>-<attempt>`. */
export function postMetricsJobId(
	postId: string,
	sampleKey: SampleKey,
	attempt: number,
	type: string = POST_METRICS_JOB_TYPE,
): string {
	return `${type}-${postId}-${sampleKey}-${attempt}`;
}

const dbConfig = (env: Env): DbConfig => ({
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
});

/** What the `context` step reports. Plain data: it is a step result. */
type ContextResult =
	| {
			kind: "ready";
			channelId: string;
			externalPostId: string;
			platform: PlatformId;
	  }
	| {
			kind: "blocked";
			channelId: string;
			reason: BlockReason;
			platform: PlatformId;
	  }
	| { kind: "stale" };

type WriteResult = { kind: "written" } | { kind: "lost" };

function hasData(reading: PostReading | null): reading is PostReading {
	return (
		reading !== null &&
		(reading.views !== null ||
			reading.likes !== null ||
			reading.comments !== null ||
			reading.shares !== null ||
			reading.watchMinutes !== null ||
			reading.averageViewSeconds !== null ||
			reading.averageViewPercent !== null)
	);
}

/**
 * One post reading. Steps: `context` (the row's channel and the platform; a Buffer or sign-in-needed account blocks the row with no vendor call), `read` (through
 * `vendorStep`, one external post id per call) and `write` (one guarded `UPDATE`). A read with no
 * data ends `done` / `no_data`; a rejected or unavailable read ends `skipped`. `adapterOf` is
 * injectable for tests.
 */
export async function runPostMetrics(
	payload: PostMetricsPayload,
	ctx: JobContext,
	options: { adapterOf?: typeof getAdapter } = {},
): Promise<void> {
	const { workspaceId, postId, sampleKey, attempt } = payload;
	const db = dbConfig(ctx.env);
	const adapterOf = options.adapterOf ?? getAdapter;

	const context = await ctx.step(
		"context",
		(): Promise<ContextResult> =>
			withStepDb(db, async (): Promise<ContextResult> => {
				const row = await getCurrentPostSample(
					workspaceId,
					postId,
					sampleKey,
					attempt,
				);
				if (!row) return { kind: "stale" };
				try {
					const channel = await getChannel(workspaceId, row.channelId);
					const platform =
						adapterOf(channel.provider, ctx.env).platforms[0] ??
						channel.platform;
					const reason: BlockReason | null =
						channel.publishVia === "buffer"
							? "buffer"
							: channel.status === "reconnect_needed"
								? "reconnect_needed"
								: null;
					if (reason !== null) {
						const changed = await finishPostSample({
							workspaceId,
							postId,
							sampleKey,
							attempt,
							result: { kind: "blocked", reason },
						});
						return changed
							? { kind: "blocked", channelId: row.channelId, reason, platform }
							: { kind: "stale" };
					}
					return {
						kind: "ready",
						channelId: row.channelId,
						externalPostId: row.externalPostId,
						platform,
					};
				} catch (error) {
					if (error instanceof ChannelNotFoundError) return { kind: "stale" };
					throw error;
				}
			}),
	);
	if (context.kind === "stale") return;
	if (context.kind === "blocked") {
		logMetricsEvent("metrics_read_blocked", {
			workspaceId,
			channelId: context.channelId,
			postId,
			sampleKey,
			attempt,
			jobId: ctx.jobId,
			platform: context.platform,
			reason: context.reason,
		});
		return;
	}
	const { channelId, externalPostId, platform } = context;
	const logIds = {
		workspaceId,
		channelId,
		postId,
		sampleKey,
		attempt,
		jobId: ctx.jobId,
		platform,
	};

	const outcome = await readMetrics<PostReading | null>({
		job: ctx,
		workspaceId,
		channelId,
		step: "read",
		isCurrent: () =>
			isPostSampleCurrent(workspaceId, postId, sampleKey, attempt),
		adapterOf,
		call: async (adapter, cred, channel, adapterCtx) => {
			if (!adapter.fetchPostMetrics) return null;
			const list = await adapter.fetchPostMetrics(adapterCtx, cred, channel, [
				externalPostId,
			]);
			const found = list.find(
				(entry) => entry.externalPostId === externalPostId,
			);
			if (!found) return null;
			return {
				views: found.views,
				likes: found.likes,
				comments: found.comments,
				shares: found.shares,
				watchMinutes: found.watchMinutes,
				averageViewSeconds: found.averageViewSeconds,
				averageViewPercent: found.averageViewPercent,
			};
		},
	});
	if (outcome.kind === "stale") return;
	const reading =
		outcome.kind === "value" && hasData(outcome.value) ? outcome.value : null;

	const written = await ctx.step(
		"write",
		(): Promise<WriteResult> =>
			withStepDb(db, async (): Promise<WriteResult> => {
				const changed = await finishPostSample({
					workspaceId,
					postId,
					sampleKey,
					attempt,
					result:
						outcome.kind === "skipped" || outcome.kind === "blocked"
							? { kind: outcome.kind, reason: outcome.reason }
							: { kind: "done", reading, now: new Date() },
				});
				return changed ? { kind: "written" } : { kind: "lost" };
			}),
	);
	if (written.kind === "lost") {
		logMetricsEvent("metrics_read_lost_race", logIds);
		return;
	}
	if (outcome.kind === "skipped") {
		logMetricsEvent("metrics_read_skipped", {
			...logIds,
			reason: outcome.reason,
		});
	} else if (outcome.kind === "blocked") {
		logMetricsEvent("metrics_read_blocked", {
			...logIds,
			reason: outcome.reason,
		});
	} else if (reading !== null) {
		logMetricsEvent("metrics_read_done", logIds);
	} else {
		logMetricsEvent("metrics_read_no_data", logIds);
	}
}

/** Builds a post-metrics job. The real one is `postMetricsJob`; tests pass another `type` and a scripted `adapterOf`. */
export function createPostMetricsJob(options?: {
	type?: string;
	adapterOf?: typeof getAdapter;
}) {
	const type = options?.type ?? POST_METRICS_JOB_TYPE;
	return defineJob({
		type,
		schema: PostMetricsPayload,
		workspaceIdOf: (payload) => payload.workspaceId,
		isCurrent: (payload, ctx) =>
			withStepDb(dbConfig(ctx.env), () =>
				isPostSampleCurrent(
					payload.workspaceId,
					payload.postId,
					payload.sampleKey,
					payload.attempt,
				),
			),
		run: (payload, ctx) =>
			runPostMetrics(payload, ctx, {
				...(options?.adapterOf ? { adapterOf: options.adapterOf } : {}),
			}),
	});
}

export const postMetricsJob = createPostMetricsJob();
