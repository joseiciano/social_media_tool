import { getDb } from "@app/db";
import { z } from "zod";

const SyncRow = z.object({ channel_id: z.uuid(), synced_at: z.date() });

/**
 * Needs a DB scope. The latest `captured_at` of the account and post samples of each channel, for
 * channels of the workspace. A channel with no sample is left out of the map. The caller leaves
 * Buffer channels out of `channelIds`: their stored rows are never read.
 */
export async function latestSyncByChannel(
	workspaceId: string,
	channelIds: readonly string[],
): Promise<Map<string, Date>> {
	const map = new Map<string, Date>();
	if (channelIds.length === 0) return map;
	const result = await getDb().query(
		`SELECT channel_id, max(captured_at) AS synced_at FROM (
			SELECT channel_id, captured_at FROM channel_metric_sample WHERE workspace_id = $1 AND channel_id = ANY($2::uuid[])
			UNION ALL
			SELECT channel_id, captured_at FROM post_metric_sample WHERE workspace_id = $1 AND channel_id = ANY($2::uuid[]) AND state = 'done' AND captured_at IS NOT NULL
		) AS samples GROUP BY channel_id`,
		[workspaceId, channelIds],
	);
	for (const raw of result.rows) {
		const row = SyncRow.parse(raw);
		map.set(row.channel_id, row.synced_at);
	}
	return map;
}

export type Followers = {
	/** The latest follower count. */
	current: number;
	/** Latest minus earliest sample inside the range; null with fewer than 2 samples there. */
	change: number | null;
};

const FollowerRow = z.object({
	channel_id: z.uuid(),
	latest: z.string(),
	in_range: z.coerce.number().int(),
	earliest_in_range: z.string().nullable(),
	latest_in_range: z.string().nullable(),
});

/**
 * Needs a DB scope. The latest follower count of each channel and its change over the range
 * (samples with `captured_at` from `since`). A channel with no follower count is left out.
 */
export async function listFollowers(
	workspaceId: string,
	channelIds: readonly string[],
	since: Date,
): Promise<Map<string, Followers>> {
	const map = new Map<string, Followers>();
	if (channelIds.length === 0) return map;
	const result = await getDb().query(
		`SELECT channel_id,
			(array_agg(followers ORDER BY captured_at DESC))[1]::text AS latest,
			count(*) FILTER (WHERE captured_at >= $3) AS in_range,
			(array_agg(followers ORDER BY captured_at ASC) FILTER (WHERE captured_at >= $3))[1]::text AS earliest_in_range,
			(array_agg(followers ORDER BY captured_at DESC) FILTER (WHERE captured_at >= $3))[1]::text AS latest_in_range
		FROM channel_metric_sample
		WHERE workspace_id = $1 AND channel_id = ANY($2::uuid[]) AND followers IS NOT NULL
		GROUP BY channel_id`,
		[workspaceId, channelIds, since],
	);
	for (const raw of result.rows) {
		const row = FollowerRow.parse(raw);
		const change =
			row.in_range >= 2 &&
			row.earliest_in_range !== null &&
			row.latest_in_range !== null
				? Number(row.latest_in_range) - Number(row.earliest_in_range)
				: null;
		map.set(row.channel_id, { current: Number(row.latest), change });
	}
	return map;
}

const PausedRow = z.object({ channel_id: z.uuid() });

/**
 * Needs a DB scope. The channels with a `blocked` plan or post row because the sign-in needs
 * renewing.
 */
export async function listPausedChannels(
	workspaceId: string,
	channelIds: readonly string[],
): Promise<Set<string>> {
	const set = new Set<string>();
	if (channelIds.length === 0) return set;
	const result = await getDb().query(
		`SELECT channel_id FROM channel_metric_plan WHERE workspace_id = $1 AND channel_id = ANY($2::uuid[]) AND state = 'blocked' AND reason = 'reconnect_needed'
		UNION
		SELECT channel_id FROM post_metric_sample WHERE workspace_id = $1 AND channel_id = ANY($2::uuid[]) AND state = 'blocked' AND reason = 'reconnect_needed'`,
		[workspaceId, channelIds],
	);
	for (const raw of result.rows) set.add(PausedRow.parse(raw).channel_id);
	return set;
}
