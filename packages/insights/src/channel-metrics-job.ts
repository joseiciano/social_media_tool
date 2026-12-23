import {
	ChannelNotFoundError,
	getAdapter,
	getChannel,
	type PlatformId,
} from "@app/connections";
import { type DbConfig, withStepDb } from "@app/db";
import {
	defineJob,
	JobAlreadyExistsError,
	type JobContext,
	startJob,
} from "@app/jobs";
import { z } from "zod";
import { logMetricsEvent } from "./log";
import {
	type BlockReason,
	type ReadOutcome,
	readMetrics,
	type SkipReason,
} from "./read-metrics";
import {
	blockChannelPlan,
	type ChannelReading,
	isChannelPlanCurrent,
	recordReadingAndMovePlan,
} from "./sample-store";
import { nextFollowerDueAt } from "./sync-plan";

export const CHANNEL_METRICS_JOB_TYPE = "channel-metrics";

export const ChannelMetricsPayload = z.object({
	workspaceId: z.uuid(),
	channelId: z.uuid(),
	attempt: z.number().int().min(0),
});
export type ChannelMetricsPayload = z.infer<typeof ChannelMetricsPayload>;

/** Instance id of one follower reading: `channel-metrics-<channelId>-<attempt>`. */
export function channelMetricsJobId(
	channelId: string,
	attempt: number,
	type: string = CHANNEL_METRICS_JOB_TYPE,
): string {
	return `${type}-${channelId}-${attempt}`;
}

const dbConfig = (env: Env): DbConfig => ({
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
});

/** What the `write` step reports. Plain data: it is a step result. */
type WriteResult =
	| { kind: "moved"; platform: PlatformId; dueAt: string; attempt: number }
	| { kind: "lost"; platform: PlatformId }
	| { kind: "gone" };

type BlockResult =
	| { kind: "blocked"; platform: PlatformId }
	| { kind: "lost"; platform: PlatformId }
	| { kind: "gone" };

/** What the `context` step reports: the reason this account cannot be read now, or nothing. */
type ContextResult =
	| { kind: "ready" }
	| { kind: "blocked"; reason: BlockReason }
	| { kind: "stale" }
	| { kind: "gone" };

/**
 * The plan's platform: the adapter's first platform, which is the channel's platform for every real
 * direct channel. A scripted adapter that reports another platform tests that platform's plan.
 */
async function platformOf(
	env: Env,
	adapterOf: typeof getAdapter,
	workspaceId: string,
	channelId: string,
): Promise<PlatformId | null> {
	try {
		const channel = await getChannel(workspaceId, channelId);
		return adapterOf(channel.provider, env).platforms[0] ?? channel.platform;
	} catch (error) {
		if (error instanceof ChannelNotFoundError) return null;
		throw error;
	}
}

/**
 * One follower reading. Steps: `context` (a Buffer or sign-in-needed account blocks the plan row with no vendor call), `read` (through `vendorStep`), then `write` (the day's sample and the
 * plan row move in one transaction) and `next` (the next instance). A read that ends skipped or with
 * no data still moves the plan, so one bad day does not stop the chain. A sign-in that ended blocks
 * the plan row; the chain restarts from the sweep. `adapterOf` is injectable for tests.
 */
export async function runChannelMetrics(
	payload: ChannelMetricsPayload,
	ctx: JobContext,
	options: { type?: string; adapterOf?: typeof getAdapter } = {},
): Promise<void> {
	const { workspaceId, channelId, attempt } = payload;
	const type = options.type ?? CHANNEL_METRICS_JOB_TYPE;
	const db = dbConfig(ctx.env);
	const adapterOf = options.adapterOf ?? getAdapter;
	const logIds = { workspaceId, channelId, attempt, jobId: ctx.jobId };

	const context = await ctx.step(
		"context",
		(): Promise<ContextResult> =>
			withStepDb(db, async (): Promise<ContextResult> => {
				if (!(await isChannelPlanCurrent(workspaceId, channelId, attempt))) {
					return { kind: "stale" };
				}
				try {
					const channel = await getChannel(workspaceId, channelId);
					if (channel.publishVia === "buffer") {
						return { kind: "blocked", reason: "buffer" };
					}
					if (channel.status === "reconnect_needed") {
						return { kind: "blocked", reason: "reconnect_needed" };
					}
					return { kind: "ready" };
				} catch (error) {
					if (error instanceof ChannelNotFoundError) return { kind: "gone" };
					throw error;
				}
			}),
	);
	if (context.kind === "gone" || context.kind === "stale") return;

	const outcome: ReadOutcome<ChannelReading | null> =
		context.kind === "blocked"
			? { kind: "blocked", reason: context.reason }
			: await readMetrics<ChannelReading | null>({
					job: ctx,
					workspaceId,
					channelId,
					step: "read",
					isCurrent: () =>
						isChannelPlanCurrent(workspaceId, channelId, attempt),
					adapterOf,
					call: async (adapter, cred, channel, adapterCtx) => {
						if (!adapter.fetchAccountMetrics) return null;
						const metrics = await adapter.fetchAccountMetrics(
							adapterCtx,
							cred,
							channel,
						);
						return { followers: metrics.followers, audience: metrics.audience };
					},
				});
	if (outcome.kind === "stale") return;

	if (outcome.kind === "blocked") {
		const blocked = await ctx.step(
			"block",
			(): Promise<BlockResult> =>
				withStepDb(db, async (): Promise<BlockResult> => {
					const platform = await platformOf(
						ctx.env,
						adapterOf,
						workspaceId,
						channelId,
					);
					if (platform === null) return { kind: "gone" };
					const changed = await blockChannelPlan({
						workspaceId,
						channelId,
						attempt,
						reason: outcome.reason,
					});
					return { kind: changed ? "blocked" : "lost", platform };
				}),
		);
		if (blocked.kind === "blocked") {
			logMetricsEvent("metrics_read_blocked", {
				...logIds,
				platform: blocked.platform,
				reason: outcome.reason,
			});
		} else if (blocked.kind === "lost") {
			logMetricsEvent("metrics_read_lost_race", {
				...logIds,
				platform: blocked.platform,
			});
		}
		return;
	}

	const reading =
		outcome.kind === "value" &&
		outcome.value !== null &&
		(outcome.value.followers !== null || outcome.value.audience !== null)
			? outcome.value
			: null;

	const written = await ctx.step(
		"write",
		(): Promise<WriteResult> =>
			withStepDb(db, async () => {
				const platform = await platformOf(
					ctx.env,
					adapterOf,
					workspaceId,
					channelId,
				);
				if (platform === null) return { kind: "gone" };
				const now = new Date();
				const moved = await recordReadingAndMovePlan({
					workspaceId,
					channelId,
					attempt,
					reading,
					now,
					nextDueAt: (oldDueAt) => nextFollowerDueAt(platform, oldDueAt, now),
				});
				return moved
					? {
							kind: "moved",
							platform,
							dueAt: moved.dueAt,
							attempt: moved.attempt,
						}
					: { kind: "lost", platform };
			}),
	);
	if (written.kind === "gone") return;
	if (written.kind === "lost") {
		logMetricsEvent("metrics_read_lost_race", {
			...logIds,
			platform: written.platform,
		});
		return;
	}
	logOutcome(outcome, reading !== null, {
		...logIds,
		platform: written.platform,
	});

	await ctx.step("next", async () => {
		try {
			await startJob(
				type,
				{ workspaceId, channelId, attempt: written.attempt },
				{
					id: channelMetricsJobId(channelId, written.attempt, type),
					runAt: new Date(written.dueAt),
				},
			);
		} catch (error) {
			if (!(error instanceof JobAlreadyExistsError)) throw error;
		}
		return { started: true };
	});
}

function logOutcome(
	outcome: { kind: "value" } | { kind: "skipped"; reason: SkipReason },
	hasData: boolean,
	fields: Parameters<typeof logMetricsEvent>[1],
): void {
	if (outcome.kind === "skipped") {
		logMetricsEvent("metrics_read_skipped", {
			...fields,
			reason: outcome.reason,
		});
	} else if (hasData) {
		logMetricsEvent("metrics_read_done", fields);
	} else {
		logMetricsEvent("metrics_read_no_data", fields);
	}
}

/** Builds a channel-metrics job. The real one is `channelMetricsJob`; tests pass another `type` and a scripted `adapterOf`. */
export function createChannelMetricsJob(options?: {
	type?: string;
	adapterOf?: typeof getAdapter;
}) {
	const type = options?.type ?? CHANNEL_METRICS_JOB_TYPE;
	return defineJob({
		type,
		schema: ChannelMetricsPayload,
		workspaceIdOf: (payload) => payload.workspaceId,
		isCurrent: (payload, ctx) =>
			withStepDb(dbConfig(ctx.env), () =>
				isChannelPlanCurrent(
					payload.workspaceId,
					payload.channelId,
					payload.attempt,
				),
			),
		run: (payload, ctx) =>
			runChannelMetrics(payload, ctx, {
				type,
				...(options?.adapterOf ? { adapterOf: options.adapterOf } : {}),
			}),
	});
}

export const channelMetricsJob = createChannelMetricsJob();
