import {
	type ChannelRef,
	getAdapter,
	listChannels,
	type PlatformId,
} from "@app/connections";
import { type DbConfig, getDb, withStepDb } from "@app/db";
import { JobAlreadyExistsError, startJob } from "@app/jobs";
import { listPublishedPosts } from "@app/scheduler";
import { z } from "zod";
import {
	CHANNEL_METRICS_JOB_TYPE,
	channelMetricsJobId,
} from "./channel-metrics-job";
import { logSweepEvent } from "./log";
import { POST_METRICS_JOB_TYPE, postMetricsJobId } from "./post-metrics-job";
import {
	deleteUnstartedChannelPlan,
	deleteUnstartedPostSample,
	insertChannelPlan,
	insertPostSamples,
} from "./sample-store";
import {
	LATE_GRACE_MS,
	nextHh07,
	SAMPLE_AGE_MS,
	type SampleKey,
	sampleKeysOf,
} from "./sync-plan";

const DAY_MS = 86_400_000;
/** The sweep looks at posts published in this many days: the 30-day reading is the last one. */
const POST_LOOKBACK_DAYS = 31;

export type SweepOptions = {
	adapterOf?: typeof getAdapter;
	/** Replaces `listChannels`; tests use it to make one workspace fail. */
	channelsOf?: typeof listChannels;
	channelType?: string;
	postType?: string;
};

export type SweepCounts = {
	workspaces: number;
	channelPlans: number;
	postRows: number;
	failedStarts: number;
	failedWorkspaces: number;
};

const WorkspaceRow = z.object({ id: z.uuid() });

const dbConfig = (env: Env): DbConfig => ({
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
});

type Counts = Omit<SweepCounts, "workspaces" | "failedWorkspaces">;

/** The direct channels of a workspace whose adapter gives metrics, with the platform the plan is keyed by. */
function metricsChannels(
	channels: ChannelRef[],
	env: Env,
	adapterOf: typeof getAdapter,
): Map<string, { channel: ChannelRef; platform: PlatformId }> {
	const found = new Map<
		string,
		{ channel: ChannelRef; platform: PlatformId }
	>();
	for (const channel of channels) {
		if (channel.publishVia !== "api") continue;
		let adapter: ReturnType<typeof getAdapter>;
		try {
			adapter = adapterOf(channel.provider, env);
		} catch {
			continue;
		}
		if (!adapter.isConfigured(env) || !adapter.capabilities.metrics) continue;
		found.set(channel.id, {
			channel,
			platform: adapter.platforms[0] ?? channel.platform,
		});
	}
	return found;
}

/** Starts a job. Null when it started or already existed; the error name when the start failed. */
async function start(
	type: string,
	payload: unknown,
	options: { id: string; runAt: Date },
): Promise<string | null> {
	try {
		await startJob(type, payload, options);
		return null;
	} catch (error) {
		if (error instanceof JobAlreadyExistsError) return null;
		return error instanceof Error ? error.name : "unknown";
	}
}

async function planChannels(
	workspaceId: string,
	channels: Map<string, { channel: ChannelRef; platform: PlatformId }>,
	now: Date,
	type: string,
	counts: Counts,
): Promise<void> {
	const dueAt = nextHh07(now);
	for (const { channel, platform } of channels.values()) {
		const inserted = await insertChannelPlan({
			workspaceId,
			channelId: channel.id,
			dueAt,
		});
		if (!inserted) continue;
		const started = await start(
			type,
			{ workspaceId, channelId: channel.id, attempt: 0 },
			{ id: channelMetricsJobId(channel.id, 0, type), runAt: dueAt },
		);
		if (started === null) {
			counts.channelPlans += 1;
			logSweepEvent("metrics_planned", {
				workspaceId,
				channelId: channel.id,
				platform,
			});
		} else {
			await deleteUnstartedChannelPlan(workspaceId, channel.id);
			logSweepEvent(
				"metrics_start_failed",
				{ workspaceId, channelId: channel.id, platform, error: started },
				"error",
			);
			counts.failedStarts += 1;
		}
	}
}

async function planPosts(
	workspaceId: string,
	channels: Map<string, { channel: ChannelRef; platform: PlatformId }>,
	now: Date,
	type: string,
	counts: Counts,
): Promise<void> {
	if (channels.size === 0) return;
	const posts = await listPublishedPosts({
		workspaceId,
		since: new Date(now.getTime() - POST_LOOKBACK_DAYS * DAY_MS),
	});
	for (const post of posts) {
		const target = channels.get(post.channelId);
		if (!target || post.publishedVia !== "api") continue;
		const keys: SampleKey[] = sampleKeysOf(target.platform).filter(
			(key) =>
				now.getTime() - (post.publishedAt.getTime() + SAMPLE_AGE_MS[key]) <=
				LATE_GRACE_MS,
		);
		for (const sampleKey of keys) {
			const dueAt = nextHh07(
				new Date(post.publishedAt.getTime() + SAMPLE_AGE_MS[sampleKey]),
			);
			const inserted = await insertPostSamples({
				workspaceId,
				postId: post.postId,
				channelId: post.channelId,
				externalPostId: post.externalPostId,
				publishedAt: post.publishedAt,
				samples: [{ sampleKey, dueAt }],
			});
			if (inserted === 0) continue;
			const started = await start(
				type,
				{ workspaceId, postId: post.postId, sampleKey, attempt: 0 },
				{ id: postMetricsJobId(post.postId, sampleKey, 0, type), runAt: dueAt },
			);
			if (started === null) {
				counts.postRows += 1;
				logSweepEvent("metrics_planned", {
					workspaceId,
					channelId: post.channelId,
					postId: post.postId,
					platform: target.platform,
					sampleKey,
				});
			} else {
				await deleteUnstartedPostSample(workspaceId, post.postId, sampleKey);
				logSweepEvent(
					"metrics_start_failed",
					{
						workspaceId,
						channelId: post.channelId,
						postId: post.postId,
						platform: target.platform,
						sampleKey,
						error: started,
					},
					"error",
				);
				counts.failedStarts += 1;
			}
		}
	}
}

/**
 * The hourly sweep. Visits every workspace that is not under deletion: plans the follower chain of
 * each direct account that gives metrics, then the missing readings of its posts sent through the
 * platform's API, and starts their jobs. A start that fails removes its row, and the next sweep
 * plans it again. An error in one workspace is logged and the sweep goes on. This is the only
 * scheduled Postgres access of the module.
 */
export async function runMetricsSweep(
	env: Env,
	now: Date,
	options: SweepOptions = {},
): Promise<SweepCounts> {
	const adapterOf = options.adapterOf ?? getAdapter;
	const channelsOf = options.channelsOf ?? listChannels;
	const channelType = options.channelType ?? CHANNEL_METRICS_JOB_TYPE;
	const postType = options.postType ?? POST_METRICS_JOB_TYPE;
	const totals: SweepCounts = {
		workspaces: 0,
		channelPlans: 0,
		postRows: 0,
		failedStarts: 0,
		failedWorkspaces: 0,
	};
	await withStepDb(dbConfig(env), async () => {
		const result = await getDb().query(
			"SELECT id FROM workspace WHERE deletion_requested_at IS NULL ORDER BY id",
		);
		const workspaceIds = result.rows.map((row) => WorkspaceRow.parse(row).id);
		for (const workspaceId of workspaceIds) {
			totals.workspaces += 1;
			const counts: Counts = { channelPlans: 0, postRows: 0, failedStarts: 0 };
			try {
				const channels = metricsChannels(
					await channelsOf(workspaceId),
					env,
					adapterOf,
				);
				await planChannels(workspaceId, channels, now, channelType, counts);
				await planPosts(workspaceId, channels, now, postType, counts);
			} catch (error) {
				totals.failedWorkspaces += 1;
				logSweepEvent(
					"metrics_sweep_workspace_failed",
					{
						workspaceId,
						error: error instanceof Error ? error.name : "unknown",
					},
					"error",
				);
			}
			totals.channelPlans += counts.channelPlans;
			totals.postRows += counts.postRows;
			totals.failedStarts += counts.failedStarts;
		}
	});
	logSweepEvent("metrics_sweep", {
		workspaces: totals.workspaces,
		channelPlans: totals.channelPlans,
		postRows: totals.postRows,
		failedStarts: totals.failedStarts,
		failedWorkspaces: totals.failedWorkspaces,
	});
	return totals;
}
