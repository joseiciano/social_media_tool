import { JobAlreadyExistsError, startJob } from "@app/jobs";
import { z } from "zod";
import {
	CHANNEL_METRICS_JOB_TYPE,
	channelMetricsJobId,
} from "./channel-metrics-job";
import { POST_METRICS_JOB_TYPE, postMetricsJobId } from "./post-metrics-job";
import {
	getChannelPlan,
	getPostSample,
	restartChannelPlan,
	restartPostSample,
	undoRestartChannelPlan,
	undoRestartPostSample,
} from "./sample-store";
import { SAMPLE_KEYS } from "./sync-plan";

/** One post reading (`postId` and `sampleKey`) or the follower plan of one channel. */
export const ReadNowInput = z.union([
	z.strictObject({ postId: z.uuid(), sampleKey: z.enum(SAMPLE_KEYS) }),
	z.strictObject({ channelId: z.uuid() }),
]);
export type ReadNowInput = z.infer<typeof ReadNowInput>;

export type ReadNowOptions = { channelType?: string; postType?: string };

/**
 * Local drives only (the dev route calls it). Needs a DB scope. Takes a `pending` row of the
 * workspace to its next attempt and starts that attempt's job with no `runAt`, so the reading
 * runs now instead of at its slot. The old attempt's instance exits at `isCurrent` when it wakes.
 * Null when the row is missing or not `pending`. Never reads a workspace id from the input.
 */
export async function startReadingNow(
	workspaceId: string,
	input: ReadNowInput,
	now: Date = new Date(),
	options: ReadNowOptions = {},
): Promise<{ jobId: string } | null> {
	if ("channelId" in input) {
		const plan = await getChannelPlan(workspaceId, input.channelId);
		if (plan?.state !== "pending") return null;
		if (!(await restartChannelPlan(plan, now, now))) return null;
		const attempt = plan.attempt + 1;
		const type = options.channelType ?? CHANNEL_METRICS_JOB_TYPE;
		const id = channelMetricsJobId(input.channelId, attempt, type);
		try {
			await startJob(
				type,
				{ workspaceId, channelId: input.channelId, attempt },
				{ id },
			);
		} catch (error) {
			if (!(error instanceof JobAlreadyExistsError)) {
				await undoRestartChannelPlan(plan);
				throw error;
			}
		}
		return { jobId: id };
	}
	const row = await getPostSample(workspaceId, input.postId, input.sampleKey);
	if (row?.state !== "pending") return null;
	const restartable = { ...row, state: "pending" as const };
	if (!(await restartPostSample(restartable, now))) return null;
	const attempt = row.attempt + 1;
	const type = options.postType ?? POST_METRICS_JOB_TYPE;
	const id = postMetricsJobId(input.postId, input.sampleKey, attempt, type);
	try {
		await startJob(
			type,
			{
				workspaceId,
				postId: input.postId,
				sampleKey: input.sampleKey,
				attempt,
			},
			{ id },
		);
	} catch (error) {
		if (!(error instanceof JobAlreadyExistsError)) {
			await undoRestartPostSample(restartable);
			throw error;
		}
	}
	return { jobId: id };
}
