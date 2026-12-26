import type { ChannelRef } from "@app/connections";
import { getDb } from "@app/db";
import type { PublishedPost } from "@app/scheduler";
import { z } from "zod";
import { Audience } from "./sample-store";

/** One YouTube channel's audience: the latest sample that has one, with its UTC day. */
export type InsightsYoutubeChannel = {
	channelId: string;
	profileId: string | null;
	handle: string;
	/** `YYYY-MM-DD` of the sample the rows come from; null when no sample has an audience. */
	day: string | null;
	/** Null when no sample has an audience; empty when YouTube gave no rows (privacy thresholds). */
	audience: Audience | null;
};

/**
 * The YouTube section: watch figures of the range's posts on the shown YouTube channels and each
 * channel's own audience. Audience percentages are shares of one channel's views and are never
 * merged across channels. A missing figure is null, never 0.
 */
export type InsightsYoutube = {
	/** Sum of the latest readings' watch minutes. */
	watchMinutes: number | null;
	/** Weighted by the posts' latest views. */
	averageViewSeconds: number | null;
	/** Weighted by the posts' latest views. */
	averageViewPercent: number | null;
	channels: InsightsYoutubeChannel[];
};

type WatchReading = {
	views: number | null;
	watchMinutes: number | null;
	averageViewSeconds: number | null;
	averageViewPercent: number | null;
};

const WatchRow = z.object({
	post_id: z.uuid(),
	views: z.string().nullable(),
	watch_minutes: z.number().nullable(),
	average_view_seconds: z.number().nullable(),
	average_view_percent: z.number().nullable(),
});

/** Needs a DB scope. The latest `done` reading of each post, with its watch figures. */
export async function listLatestWatchReadings(
	workspaceId: string,
	postIds: readonly string[],
): Promise<Map<string, WatchReading>> {
	const map = new Map<string, WatchReading>();
	if (postIds.length === 0) return map;
	const result = await getDb().query(
		"SELECT DISTINCT ON (post_id) post_id, views, watch_minutes, average_view_seconds, average_view_percent FROM post_metric_sample WHERE workspace_id = $1 AND post_id = ANY($2::uuid[]) AND state = 'done' AND captured_at IS NOT NULL ORDER BY post_id, captured_at DESC",
		[workspaceId, postIds],
	);
	for (const raw of result.rows) {
		const row = WatchRow.parse(raw);
		map.set(row.post_id, {
			views: row.views === null ? null : Number(row.views),
			watchMinutes: row.watch_minutes,
			averageViewSeconds: row.average_view_seconds,
			averageViewPercent: row.average_view_percent,
		});
	}
	return map;
}

const AudienceSampleRow = z.object({
	channel_id: z.uuid(),
	day: z.string(),
	audience: z.unknown(),
});

/**
 * Needs a DB scope. The latest sample with an audience of each channel. A stored audience that
 * does not parse counts as no audience.
 */
export async function listLatestAudiences(
	workspaceId: string,
	channelIds: readonly string[],
): Promise<Map<string, { day: string; audience: Audience }>> {
	const map = new Map<string, { day: string; audience: Audience }>();
	if (channelIds.length === 0) return map;
	const result = await getDb().query(
		"SELECT DISTINCT ON (channel_id) channel_id, to_char(day, 'YYYY-MM-DD') AS day, audience FROM channel_metric_sample WHERE workspace_id = $1 AND channel_id = ANY($2::uuid[]) AND audience IS NOT NULL ORDER BY channel_id, captured_at DESC",
		[workspaceId, channelIds],
	);
	for (const raw of result.rows) {
		const row = AudienceSampleRow.parse(raw);
		const audience = Audience.safeParse(row.audience);
		if (audience.success) {
			map.set(row.channel_id, { day: row.day, audience: audience.data });
		}
	}
	return map;
}

function sumOf(values: (number | null)[]): number | null {
	let total: number | null = null;
	for (const value of values) {
		if (value !== null) total = (total ?? 0) + value;
	}
	return total;
}

/** Average of `pick` weighted by views; posts with no value or no views are left out. */
function weightedAverage(
	readings: WatchReading[],
	pick: (reading: WatchReading) => number | null,
): number | null {
	let sum = 0;
	let weight = 0;
	for (const reading of readings) {
		const value = pick(reading);
		if (value === null || reading.views === null || reading.views <= 0) {
			continue;
		}
		sum += value * reading.views;
		weight += reading.views;
	}
	return weight === 0 ? null : sum / weight;
}

/**
 * Needs a DB scope. The YouTube block for the shown channels, or null when no direct YouTube
 * channel is shown or none has a value. `posts` are the range's direct posts.
 */
export async function buildYoutube(args: {
	workspaceId: string;
	channels: ChannelRef[];
	posts: PublishedPost[];
}): Promise<InsightsYoutube | null> {
	const youtube = args.channels.filter(
		(channel) => channel.platform === "youtube" && channel.publishVia === "api",
	);
	if (youtube.length === 0) return null;
	const ids = new Set(youtube.map((channel) => channel.id));
	const [watch, audiences] = await Promise.all([
		listLatestWatchReadings(
			args.workspaceId,
			args.posts
				.filter((post) => ids.has(post.channelId))
				.map((post) => post.postId),
		),
		listLatestAudiences(
			args.workspaceId,
			youtube.map((channel) => channel.id),
		),
	]);
	const readings = [...watch.values()];
	const watchMinutes = sumOf(readings.map((reading) => reading.watchMinutes));
	const averageViewSeconds = weightedAverage(
		readings,
		(reading) => reading.averageViewSeconds,
	);
	const averageViewPercent = weightedAverage(
		readings,
		(reading) => reading.averageViewPercent,
	);
	if (
		watchMinutes === null &&
		averageViewSeconds === null &&
		averageViewPercent === null &&
		audiences.size === 0
	) {
		return null;
	}
	return {
		watchMinutes,
		averageViewSeconds,
		averageViewPercent,
		channels: youtube.map((channel) => {
			const latest = audiences.get(channel.id);
			return {
				channelId: channel.id,
				profileId: channel.profileId,
				handle: channel.handle,
				day: latest?.day ?? null,
				audience: latest?.audience ?? null,
			};
		}),
	};
}
