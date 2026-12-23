import type { PostMetrics } from "@app/connections";
import { getDb, type Tx, withTransaction } from "@app/db";
import { z } from "zod";
import { SAMPLE_KEYS, type SampleKey } from "./sync-plan";

export const Audience = z.array(
	z.object({
		ageGroup: z.string(),
		gender: z.string(),
		percent: z.number(),
	}),
);
export type Audience = z.infer<typeof Audience>;

export type ChannelMetricPlan = {
	channelId: string;
	workspaceId: string;
	state: "pending" | "blocked";
	reason: string | null;
	dueAt: Date;
	attempt: number;
	attemptStartedAt: Date;
};

const PlanRow = z.object({
	channel_id: z.uuid(),
	workspace_id: z.uuid(),
	state: z.enum(["pending", "blocked"]),
	reason: z.string().nullable(),
	due_at: z.date(),
	attempt: z.number().int(),
	attempt_started_at: z.date(),
});

function planOf(row: unknown): ChannelMetricPlan {
	const parsed = PlanRow.parse(row);
	return {
		channelId: parsed.channel_id,
		workspaceId: parsed.workspace_id,
		state: parsed.state,
		reason: parsed.reason,
		dueAt: parsed.due_at,
		attempt: parsed.attempt,
		attemptStartedAt: parsed.attempt_started_at,
	};
}

/** Needs a DB scope. The plan row of a channel, or null. */
export async function getChannelPlan(
	workspaceId: string,
	channelId: string,
): Promise<ChannelMetricPlan | null> {
	const result = await getDb().query(
		"SELECT channel_id, workspace_id, state, reason, due_at, attempt, attempt_started_at FROM channel_metric_plan WHERE workspace_id = $1 AND channel_id = $2",
		[workspaceId, channelId],
	);
	return result.rows[0] ? planOf(result.rows[0]) : null;
}

/** Needs a DB scope. Inserts the plan row for a channel; no row is written when one exists. Returns true when inserted. */
export async function insertChannelPlan(input: {
	workspaceId: string;
	channelId: string;
	dueAt: Date;
}): Promise<boolean> {
	const result = await getDb().query(
		"INSERT INTO channel_metric_plan (channel_id, workspace_id, state, due_at, attempt, attempt_started_at) VALUES ($1, $2, 'pending', $3, 0, now()) ON CONFLICT (channel_id) DO NOTHING",
		[input.channelId, input.workspaceId, input.dueAt],
	);
	return result.rowCount === 1;
}

/** Needs a DB scope. True when the plan row exists, is pending, has this attempt and its workspace is not being deleted. */
export async function isChannelPlanCurrent(
	workspaceId: string,
	channelId: string,
	attempt: number,
): Promise<boolean> {
	const result = await getDb().query(
		"SELECT 1 FROM channel_metric_plan p JOIN workspace w ON w.id = p.workspace_id WHERE p.workspace_id = $1 AND p.channel_id = $2 AND p.state = 'pending' AND p.attempt = $3 AND w.deletion_requested_at IS NULL",
		[workspaceId, channelId, attempt],
	);
	return result.rows.length === 1;
}

/** Needs a DB scope. Guarded by the attempt: true when this call blocked the row. */
export async function blockChannelPlan(input: {
	workspaceId: string;
	channelId: string;
	attempt: number;
	reason: string;
}): Promise<boolean> {
	const result = await getDb().query(
		"UPDATE channel_metric_plan SET state = 'blocked', reason = $4, updated_at = now() WHERE workspace_id = $1 AND channel_id = $2 AND attempt = $3 AND state = 'pending'",
		[input.workspaceId, input.channelId, input.attempt, input.reason],
	);
	return result.rowCount === 1;
}

export type ChannelReading = {
	followers: number | null;
	audience: Audience | null;
};

export type MovedPlan = { moved: true; dueAt: string; attempt: number };

type MoveInput = {
	workspaceId: string;
	channelId: string;
	attempt: number;
	/** The next `due_at`, from the row's old `due_at`. */
	nextDueAt: (oldDueAt: Date) => Date;
	/** The reading to store as the day's sample, or null for none. */
	reading: ChannelReading | null;
	now: Date;
};

async function upsertSample(
	tx: Tx,
	input: { workspaceId: string; channelId: string; now: Date },
	reading: ChannelReading,
): Promise<void> {
	await tx.query(
		"INSERT INTO channel_metric_sample (workspace_id, channel_id, day, captured_at, followers, audience) VALUES ($1, $2, ($3::timestamptz AT TIME ZONE 'UTC')::date, $3, $4, $5::jsonb) ON CONFLICT (channel_id, day) DO UPDATE SET captured_at = EXCLUDED.captured_at, followers = EXCLUDED.followers, audience = EXCLUDED.audience",
		[
			input.workspaceId,
			input.channelId,
			input.now,
			reading.followers,
			reading.audience === null ? null : JSON.stringify(reading.audience),
		],
	);
}

/**
 * Needs a DB scope. In one transaction: stores the day's sample (a second reading on the same UTC
 * day replaces the first) and moves the plan row to the next attempt, guarded by the old attempt.
 * Returns null when the row is not at this attempt any more and not at the next one either (a lost
 * race: nothing is written). A retry after a committed move finds the next attempt and returns it.
 */
export async function recordReadingAndMovePlan(
	input: MoveInput,
): Promise<MovedPlan | null> {
	return withTransaction(async (tx) => {
		const found = await tx.query(
			"SELECT due_at FROM channel_metric_plan WHERE workspace_id = $1 AND channel_id = $2 AND attempt = $3 AND state = 'pending' FOR UPDATE",
			[input.workspaceId, input.channelId, input.attempt],
		);
		const row = found.rows[0];
		if (!row) {
			const moved = await tx.query(
				"SELECT due_at FROM channel_metric_plan WHERE workspace_id = $1 AND channel_id = $2 AND attempt = $3 AND state = 'pending'",
				[input.workspaceId, input.channelId, input.attempt + 1],
			);
			const dueAt = moved.rows[0]?.due_at;
			return dueAt instanceof Date
				? {
						moved: true,
						dueAt: dueAt.toISOString(),
						attempt: input.attempt + 1,
					}
				: null;
		}
		const oldDueAt = z.date().parse(row.due_at);
		if (input.reading) await upsertSample(tx, input, input.reading);
		const nextDueAt = input.nextDueAt(oldDueAt);
		await tx.query(
			"UPDATE channel_metric_plan SET due_at = $4, attempt = attempt + 1, attempt_started_at = $5, updated_at = now() WHERE workspace_id = $1 AND channel_id = $2 AND attempt = $3 AND state = 'pending'",
			[input.workspaceId, input.channelId, input.attempt, nextDueAt, input.now],
		);
		return {
			moved: true,
			dueAt: nextDueAt.toISOString(),
			attempt: input.attempt + 1,
		};
	});
}

export type ChannelSample = {
	id: string;
	channelId: string;
	day: string;
	capturedAt: Date;
	followers: number | null;
	audience: Audience | null;
};

const SampleRow = z.object({
	id: z.uuid(),
	channel_id: z.uuid(),
	day: z.string(),
	captured_at: z.date(),
	followers: z.string().nullable(),
	audience: z.unknown(),
});

/** Needs a DB scope. The samples of a channel, newest first. `audience` is parsed with Zod. */
export async function listChannelSamples(
	workspaceId: string,
	channelId: string,
	limit = 90,
): Promise<ChannelSample[]> {
	const result = await getDb().query(
		"SELECT id, channel_id, to_char(day, 'YYYY-MM-DD') AS day, captured_at, followers, audience FROM channel_metric_sample WHERE workspace_id = $1 AND channel_id = $2 ORDER BY captured_at DESC LIMIT $3",
		[workspaceId, channelId, limit],
	);
	return result.rows.map((raw) => {
		const row = SampleRow.parse(raw);
		return {
			id: row.id,
			channelId: row.channel_id,
			day: row.day,
			capturedAt: row.captured_at,
			followers: row.followers === null ? null : Number(row.followers),
			audience:
				row.audience === null || row.audience === undefined
					? null
					: Audience.parse(row.audience),
		};
	});
}

export type PostReading = Omit<PostMetrics, "externalPostId">;

export type PostSampleState = "pending" | "blocked" | "done" | "skipped";

export type PostMetricSample = {
	postId: string;
	sampleKey: SampleKey;
	workspaceId: string;
	channelId: string;
	externalPostId: string;
	publishedAt: Date;
	dueAt: Date;
	state: PostSampleState;
	reason: string | null;
	attempt: number;
	attemptStartedAt: Date;
	capturedAt: Date | null;
	views: number | null;
	likes: number | null;
	comments: number | null;
	shares: number | null;
	watchMinutes: number | null;
	averageViewSeconds: number | null;
	averageViewPercent: number | null;
};

const count = z.string().nullable();

const PostSampleRow = z.object({
	post_id: z.uuid(),
	sample_key: z.enum(SAMPLE_KEYS),
	workspace_id: z.uuid(),
	channel_id: z.uuid(),
	external_post_id: z.string(),
	published_at: z.date(),
	due_at: z.date(),
	state: z.enum(["pending", "blocked", "done", "skipped"]),
	reason: z.string().nullable(),
	attempt: z.number().int(),
	attempt_started_at: z.date(),
	captured_at: z.date().nullable(),
	views: count,
	likes: count,
	comments: count,
	shares: count,
	watch_minutes: z.number().nullable(),
	average_view_seconds: z.number().nullable(),
	average_view_percent: z.number().nullable(),
});

const numberOrNull = (value: string | null): number | null =>
	value === null ? null : Number(value);

const POST_SAMPLE_COLUMNS =
	"post_id, sample_key, workspace_id, channel_id, external_post_id, published_at, due_at, state, reason, attempt, attempt_started_at, captured_at, views, likes, comments, shares, watch_minutes, average_view_seconds, average_view_percent";

function postSampleOf(raw: unknown): PostMetricSample {
	const row = PostSampleRow.parse(raw);
	return {
		postId: row.post_id,
		sampleKey: row.sample_key,
		workspaceId: row.workspace_id,
		channelId: row.channel_id,
		externalPostId: row.external_post_id,
		publishedAt: row.published_at,
		dueAt: row.due_at,
		state: row.state,
		reason: row.reason,
		attempt: row.attempt,
		attemptStartedAt: row.attempt_started_at,
		capturedAt: row.captured_at,
		views: numberOrNull(row.views),
		likes: numberOrNull(row.likes),
		comments: numberOrNull(row.comments),
		shares: numberOrNull(row.shares),
		watchMinutes: row.watch_minutes,
		averageViewSeconds: row.average_view_seconds,
		averageViewPercent: row.average_view_percent,
	};
}

/**
 * Needs a DB scope. Plans readings for one post: one `pending` row per key at attempt 0. A key that
 * already has a row is left alone. Returns the number of rows inserted.
 */
export async function insertPostSamples(input: {
	workspaceId: string;
	postId: string;
	channelId: string;
	externalPostId: string;
	publishedAt: Date;
	samples: { sampleKey: SampleKey; dueAt: Date }[];
}): Promise<number> {
	const result = await getDb().query(
		"INSERT INTO post_metric_sample (post_id, sample_key, workspace_id, channel_id, external_post_id, published_at, due_at, state, attempt, attempt_started_at) SELECT $1, t.sample_key, $2, $3, $4, $5, t.due_at, 'pending', 0, now() FROM unnest($6::text[], $7::timestamptz[]) AS t (sample_key, due_at) ON CONFLICT (post_id, sample_key) DO NOTHING",
		[
			input.postId,
			input.workspaceId,
			input.channelId,
			input.externalPostId,
			input.publishedAt,
			input.samples.map((sample) => sample.sampleKey),
			input.samples.map((sample) => sample.dueAt),
		],
	);
	return result.rowCount ?? 0;
}

/** Needs a DB scope. One row of a post, or null. */
export async function getPostSample(
	workspaceId: string,
	postId: string,
	sampleKey: SampleKey,
): Promise<PostMetricSample | null> {
	const result = await getDb().query(
		`SELECT ${POST_SAMPLE_COLUMNS} FROM post_metric_sample WHERE workspace_id = $1 AND post_id = $2 AND sample_key = $3`,
		[workspaceId, postId, sampleKey],
	);
	return result.rows[0] ? postSampleOf(result.rows[0]) : null;
}

/** Needs a DB scope. The rows of a post, oldest key first by due time. */
export async function listPostSamples(
	workspaceId: string,
	postId: string,
): Promise<PostMetricSample[]> {
	const result = await getDb().query(
		`SELECT ${POST_SAMPLE_COLUMNS} FROM post_metric_sample WHERE workspace_id = $1 AND post_id = $2 ORDER BY due_at, sample_key`,
		[workspaceId, postId],
	);
	return result.rows.map(postSampleOf);
}

/**
 * Needs a DB scope. The row a job at this attempt may read: `pending`, same attempt, workspace not
 * under deletion. Null otherwise.
 */
export async function getCurrentPostSample(
	workspaceId: string,
	postId: string,
	sampleKey: SampleKey,
	attempt: number,
): Promise<{ channelId: string; externalPostId: string } | null> {
	const result = await getDb().query(
		"SELECT s.channel_id, s.external_post_id FROM post_metric_sample s JOIN workspace w ON w.id = s.workspace_id WHERE s.workspace_id = $1 AND s.post_id = $2 AND s.sample_key = $3 AND s.state = 'pending' AND s.attempt = $4 AND w.deletion_requested_at IS NULL",
		[workspaceId, postId, sampleKey, attempt],
	);
	const row = result.rows[0];
	if (!row) return null;
	return z
		.object({ channel_id: z.uuid(), external_post_id: z.string() })
		.transform((r) => ({
			channelId: r.channel_id,
			externalPostId: r.external_post_id,
		}))
		.parse(row);
}

/** Needs a DB scope. True when the row exists, is pending, has this attempt and its workspace is not being deleted. */
export async function isPostSampleCurrent(
	workspaceId: string,
	postId: string,
	sampleKey: SampleKey,
	attempt: number,
): Promise<boolean> {
	return (
		(await getCurrentPostSample(workspaceId, postId, sampleKey, attempt)) !==
		null
	);
}

export type PostSampleResult =
	| { kind: "done"; reading: PostReading | null; now: Date }
	| { kind: "skipped"; reason: string }
	| { kind: "blocked"; reason: string };

/**
 * Needs a DB scope. One guarded `UPDATE`: the row ends `done` (all metrics null and reason `no_data`
 * when `reading` is null), `skipped` or `blocked`. True when this call changed the row; false when the row is
 * not `pending` at this attempt any more (a lost race: nothing is written).
 */
export async function finishPostSample(input: {
	workspaceId: string;
	postId: string;
	sampleKey: SampleKey;
	attempt: number;
	result: PostSampleResult;
}): Promise<boolean> {
	const { result } = input;
	const reading = result.kind === "done" ? result.reading : null;
	const reason =
		result.kind === "done" ? (reading ? null : "no_data") : result.reason;
	const outcome = await getDb().query(
		"UPDATE post_metric_sample SET state = $5, reason = $6, captured_at = $7, views = $8, likes = $9, comments = $10, shares = $11, watch_minutes = $12, average_view_seconds = $13, average_view_percent = $14 WHERE workspace_id = $1 AND post_id = $2 AND sample_key = $3 AND attempt = $4 AND state = 'pending'",
		[
			input.workspaceId,
			input.postId,
			input.sampleKey,
			input.attempt,
			result.kind,
			reason,
			result.kind === "done" ? result.now : null,
			reading?.views ?? null,
			reading?.likes ?? null,
			reading?.comments ?? null,
			reading?.shares ?? null,
			reading?.watchMinutes ?? null,
			reading?.averageViewSeconds ?? null,
			reading?.averageViewPercent ?? null,
		],
	);
	return outcome.rowCount === 1;
}

/** Needs a DB scope. Removes a plan row whose first job did not start (the undo rule). Only a fresh `pending` row at attempt 0 goes. */
export async function deleteUnstartedChannelPlan(
	workspaceId: string,
	channelId: string,
): Promise<boolean> {
	const result = await getDb().query(
		"DELETE FROM channel_metric_plan WHERE workspace_id = $1 AND channel_id = $2 AND state = 'pending' AND attempt = 0",
		[workspaceId, channelId],
	);
	return result.rowCount === 1;
}

/** Needs a DB scope. Removes a post row whose job did not start (the undo rule). Only a fresh `pending` row at attempt 0 goes. */
export async function deleteUnstartedPostSample(
	workspaceId: string,
	postId: string,
	sampleKey: SampleKey,
): Promise<boolean> {
	const result = await getDb().query(
		"DELETE FROM post_metric_sample WHERE workspace_id = $1 AND post_id = $2 AND sample_key = $3 AND state = 'pending' AND attempt = 0",
		[workspaceId, postId, sampleKey],
	);
	return result.rowCount === 1;
}

/** A `blocked` row, or a `pending` row that has not moved for too long, that the sweep may restart. */
export type RestartablePostSample = {
	postId: string;
	sampleKey: SampleKey;
	channelId: string;
	state: "pending" | "blocked";
	reason: string | null;
	dueAt: Date;
	attempt: number;
	attemptStartedAt: Date;
};

const RestartableRow = z.object({
	post_id: z.uuid(),
	sample_key: z.enum(SAMPLE_KEYS),
	channel_id: z.uuid(),
	state: z.enum(["pending", "blocked"]),
	reason: z.string().nullable(),
	due_at: z.date(),
	attempt: z.number().int(),
	attempt_started_at: z.date(),
});

/**
 * Needs a DB scope. The rows of a workspace the sweep may restart: every `blocked` row, and every
 * `pending` row whose `greatest(due_at, attempt_started_at)` is before `deadBefore`.
 */
export async function listRestartablePostSamples(
	workspaceId: string,
	deadBefore: Date,
): Promise<RestartablePostSample[]> {
	const result = await getDb().query(
		"SELECT post_id, sample_key, channel_id, state, reason, due_at, attempt, attempt_started_at FROM post_metric_sample WHERE workspace_id = $1 AND (state = 'blocked' OR (state = 'pending' AND greatest(due_at, attempt_started_at) < $2)) ORDER BY due_at, post_id, sample_key",
		[workspaceId, deadBefore],
	);
	return result.rows.map((raw) => {
		const row = RestartableRow.parse(raw);
		return {
			postId: row.post_id,
			sampleKey: row.sample_key,
			channelId: row.channel_id,
			state: row.state,
			reason: row.reason,
			dueAt: row.due_at,
			attempt: row.attempt,
			attemptStartedAt: row.attempt_started_at,
		};
	});
}

/** Needs a DB scope. Guarded by state and attempt: a `blocked` row more than seven days past its original `due_at` ends `skipped` / `too_late`. True when changed. */
export async function skipBlockedPostSampleTooLate(input: {
	workspaceId: string;
	postId: string;
	sampleKey: SampleKey;
	attempt: number;
}): Promise<boolean> {
	const result = await getDb().query(
		"UPDATE post_metric_sample SET state = 'skipped', reason = 'too_late' WHERE workspace_id = $1 AND post_id = $2 AND sample_key = $3 AND attempt = $4 AND state = 'blocked'",
		[input.workspaceId, input.postId, input.sampleKey, input.attempt],
	);
	return result.rowCount === 1;
}

/** Needs a DB scope. One guarded `UPDATE`: the row (still the one read) becomes `pending` at the next attempt, fresh window, `due_at` unchanged. True when this call restarted it. */
export async function restartPostSample(
	row: RestartablePostSample & { workspaceId: string },
	now: Date,
): Promise<boolean> {
	const result = await getDb().query(
		"UPDATE post_metric_sample SET state = 'pending', reason = NULL, attempt = attempt + 1, attempt_started_at = $6 WHERE workspace_id = $1 AND post_id = $2 AND sample_key = $3 AND attempt = $4 AND state = $5",
		[row.workspaceId, row.postId, row.sampleKey, row.attempt, row.state, now],
	);
	return result.rowCount === 1;
}

/** Needs a DB scope. Undo of `restartPostSample` when the new job did not start: guarded by the restarted attempt. */
export async function undoRestartPostSample(
	row: RestartablePostSample & { workspaceId: string },
): Promise<boolean> {
	const result = await getDb().query(
		"UPDATE post_metric_sample SET state = $5, reason = $6, attempt = $4, attempt_started_at = $7 WHERE workspace_id = $1 AND post_id = $2 AND sample_key = $3 AND attempt = $4 + 1 AND state = 'pending'",
		[
			row.workspaceId,
			row.postId,
			row.sampleKey,
			row.attempt,
			row.state,
			row.reason,
			row.attemptStartedAt,
		],
	);
	return result.rowCount === 1;
}

/** Needs a DB scope. The plan rows of a workspace the sweep may restart: every `blocked` row and every dead `pending` row. */
export async function listRestartableChannelPlans(
	workspaceId: string,
	deadBefore: Date,
): Promise<ChannelMetricPlan[]> {
	const result = await getDb().query(
		"SELECT channel_id, workspace_id, state, reason, due_at, attempt, attempt_started_at FROM channel_metric_plan WHERE workspace_id = $1 AND (state = 'blocked' OR (state = 'pending' AND greatest(due_at, attempt_started_at) < $2)) ORDER BY channel_id",
		[workspaceId, deadBefore],
	);
	return result.rows.map(planOf);
}

/** Needs a DB scope. One guarded `UPDATE`: the plan row (still the one read) becomes `pending` at the next attempt with `due_at` and `attempt_started_at` as given. True when this call restarted it. */
export async function restartChannelPlan(
	plan: ChannelMetricPlan,
	dueAt: Date,
	now: Date,
): Promise<boolean> {
	const result = await getDb().query(
		"UPDATE channel_metric_plan SET state = 'pending', reason = NULL, due_at = $5, attempt = attempt + 1, attempt_started_at = $6, updated_at = now() WHERE workspace_id = $1 AND channel_id = $2 AND attempt = $3 AND state = $4",
		[plan.workspaceId, plan.channelId, plan.attempt, plan.state, dueAt, now],
	);
	return result.rowCount === 1;
}

/** Needs a DB scope. Undo of `restartChannelPlan` when the new job did not start: guarded by the restarted attempt. */
export async function undoRestartChannelPlan(
	plan: ChannelMetricPlan,
): Promise<boolean> {
	const result = await getDb().query(
		"UPDATE channel_metric_plan SET state = $4, reason = $5, due_at = $6, attempt = $3, attempt_started_at = $7, updated_at = now() WHERE workspace_id = $1 AND channel_id = $2 AND attempt = $3 + 1 AND state = 'pending'",
		[
			plan.workspaceId,
			plan.channelId,
			plan.attempt,
			plan.state,
			plan.reason,
			plan.dueAt,
			plan.attemptStartedAt,
		],
	);
	return result.rowCount === 1;
}
