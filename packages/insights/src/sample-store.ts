import { getDb, type Tx, withTransaction } from "@app/db";
import { z } from "zod";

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
