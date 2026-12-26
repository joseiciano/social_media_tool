import {
	type ChannelRef,
	getAdapter,
	listChannels,
	type PlatformId,
} from "@app/connections";
import { getDb } from "@app/db";
import { listPublishedPosts, type PublishedPost } from "@app/scheduler";
import { assertProfileInWorkspace, listProfiles } from "@app/workspace";
import { z } from "zod";
import {
	latestSyncByChannel,
	listFollowers,
	listPausedChannels,
} from "./channel-rows";
import { type RangeDays, RangeDaysSchema, type TileKey } from "./format";
import { buildYoutube, type InsightsYoutube } from "./youtube";

export const POSTS_PER_RANGE_CAP = 1000;
const DAY_MS = 86_400_000;

export const GetInsightsInput = z.object({
	workspaceId: z.uuid(),
	profile: z.union([z.literal("all"), z.uuid()]),
	rangeDays: RangeDaysSchema,
	tzOffsetMinutes: z.number().int().min(-840).max(840),
});
export type GetInsightsInput = z.input<typeof GetInsightsInput>;

export type InsightsTile = {
	key: TileKey;
	/** Null when no post of the range gave a value. */
	value: number | null;
	/** Null when no post of the previous range gave a value. */
	previous: number | null;
};

/**
 * One row of the By channel table. `kind` says what the row shows: `numbers` (the counts, with
 * `paused` when the sign-in needs renewing), or one sentence for a Buffer channel, a platform
 * with no metrics, or an account with no reading yet. A missing number is null, never 0.
 */
export type InsightsChannel = {
	channelId: string;
	profileId: string | null;
	platform: PlatformId;
	handle: string;
	kind: "numbers" | "buffer" | "unavailable" | "first_sync";
	paused: boolean;
	views: number | null;
	likes: number | null;
	comments: number | null;
	followers: number | null;
	/** Latest minus earliest follower count in the range; null with fewer than 2 samples. */
	followersChange: number | null;
	/** ISO time of the latest sample of the channel's posts and account. */
	lastSyncAt: string | null;
};

/**
 * One row of the By profile table: every channel of the profile (Buffer included) and the sums of
 * its By channel rows. A sum where no channel gave a value is null, never 0.
 */
export type InsightsProfile = {
	profileId: string;
	channels: number;
	views: number | null;
	likes: number | null;
	comments: number | null;
};

/** One published post of the range, newest first. A missing number is null, never 0. */
export type InsightsPost = {
	postId: string;
	channelId: string;
	caption: string;
	/** ISO time. */
	publishedAt: string;
	/** The day it was published in the browser's time zone, `YYYY-MM-DD`. */
	publishDay: string;
	externalUrl: string | null;
	publishedVia: "api" | "buffer";
	/** True when a reading exists; a Buffer post never has one. */
	hasReading: boolean;
	views: number | null;
	likes: number | null;
	comments: number | null;
};

/**
 * One day of the chart. `views` is the sum of the latest views of the direct posts published that
 * day: 0 with no post, null when posts exist but none has a views number.
 */
export type InsightsDay = {
	day: string;
	posts: number;
	views: number | null;
};

export type InsightsDeps = {
	env: Env;
	adapterOf?: typeof getAdapter;
};

export type InsightsResult = {
	rangeDays: RangeDays;
	/** The offset the days were cut with, minutes east of UTC. */
	tzOffsetMinutes: number;
	posts: InsightsPost[];
	/** One entry for each day from the day of the range start to today, oldest first. */
	days: InsightsDay[];
	tiles: InsightsTile[];
	channels: InsightsChannel[];
	/** One row per profile; empty unless the profile is "all" and the workspace has several profiles. */
	profiles: InsightsProfile[];
	/** Watch figures and audience of the shown YouTube channels; null when there is nothing to show. */
	youtube: InsightsYoutube | null;
	/** The time the numbers were read, ISO. "Last sync" ages are measured against it. */
	generatedAt: string;
	/** More than 1000 posts in a range: only the newest 1000 are counted. */
	capped: boolean;
};

type Counts = {
	views: number | null;
	likes: number | null;
	comments: number | null;
};

const ReadingRow = z.object({
	post_id: z.uuid(),
	views: z.string().nullable(),
	likes: z.string().nullable(),
	comments: z.string().nullable(),
});

/**
 * Needs a DB scope. The latest `done` reading of each post (greatest `captured_at`), for posts of
 * the workspace. A post with no `done` row is missing from the map.
 */
export async function listLatestPostReadings(
	workspaceId: string,
	postIds: readonly string[],
): Promise<Map<string, Counts>> {
	const map = new Map<string, Counts>();
	if (postIds.length === 0) return map;
	const result = await getDb().query(
		"SELECT DISTINCT ON (post_id) post_id, views, likes, comments FROM post_metric_sample WHERE workspace_id = $1 AND post_id = ANY($2::uuid[]) AND state = 'done' AND captured_at IS NOT NULL ORDER BY post_id, captured_at DESC",
		[workspaceId, postIds],
	);
	for (const raw of result.rows) {
		const row = ReadingRow.parse(raw);
		const toNumber = (value: string | null) =>
			value === null ? null : Number(value);
		map.set(row.post_id, {
			views: toNumber(row.views),
			likes: toNumber(row.likes),
			comments: toNumber(row.comments),
		});
	}
	return map;
}

const MINUTE_MS = 60_000;

/** A link from a vendor is kept only when it is an http or https address. */
export function webUrlOrNull(value: string | null): string | null {
	if (value === null) return null;
	try {
		const { protocol } = new URL(value);
		return protocol === "http:" || protocol === "https:" ? value : null;
	} catch {
		return null;
	}
}

/** The `YYYY-MM-DD` day of a time in the zone `offsetMinutes` east of UTC. */
export function localDayOf(timeMs: number, offsetMinutes: number): string {
	return new Date(timeMs + offsetMinutes * MINUTE_MS)
		.toISOString()
		.slice(0, 10);
}

function buildDays(args: {
	posts: PublishedPost[];
	isDirect: (post: PublishedPost) => boolean;
	readings: Map<string, Counts>;
	rangeStartMs: number;
	nowMs: number;
	offset: number;
}): InsightsDay[] {
	const byDay = new Map<string, InsightsDay>();
	const first = Math.floor(
		(args.rangeStartMs + args.offset * MINUTE_MS) / DAY_MS,
	);
	const last = Math.floor((args.nowMs + args.offset * MINUTE_MS) / DAY_MS);
	for (let day = first; day <= last; day++) {
		const key = new Date(day * DAY_MS).toISOString().slice(0, 10);
		byDay.set(key, { day: key, posts: 0, views: 0 });
	}
	const hasViews = new Set<string>();
	for (const post of args.posts) {
		if (!args.isDirect(post)) continue;
		const key = localDayOf(post.publishedAt.getTime(), args.offset);
		const entry = byDay.get(key);
		if (!entry) continue;
		entry.posts += 1;
		const views = args.readings.get(post.postId)?.views ?? null;
		if (views === null) continue;
		hasViews.add(key);
		entry.views = (entry.views ?? 0) + views;
	}
	for (const entry of byDay.values()) {
		if (entry.posts > 0 && !hasViews.has(entry.day)) entry.views = null;
	}
	return [...byDay.values()];
}

function sumOf(values: (number | null)[]): number | null {
	let total: number | null = null;
	for (const value of values) {
		if (value !== null) total = (total ?? 0) + value;
	}
	return total;
}

/**
 * Needs a DB scope. The tiles of the Insights page for the workspace: totals of the latest readings
 * of the posts published in the last `rangeDays` days and in the `rangeDays` days before, on the
 * profile's channels (every channel for "all"). Views, likes and comments count posts on direct
 * channels only; a total where no post gave a value is null. `channels` has one row per channel of
 * the profile. Rejects with `ProfileNotFoundError` for a profile id that is not in the workspace.
 */
export async function getInsights(
	input: GetInsightsInput,
	now: Date,
	deps: InsightsDeps,
): Promise<InsightsResult> {
	const { workspaceId, profile, rangeDays, tzOffsetMinutes } =
		GetInsightsInput.parse(input);
	if (profile !== "all") await assertProfileInWorkspace(workspaceId, profile);
	const channels = await listChannels(
		workspaceId,
		profile === "all" ? {} : { profileId: profile },
	);
	const directOf = new Map(
		channels.map((channel) => [channel.id, channel.publishVia === "api"]),
	);
	const rangeStart = now.getTime() - rangeDays * DAY_MS;
	const published = await listPublishedPosts({
		workspaceId,
		since: new Date(now.getTime() - 2 * rangeDays * DAY_MS),
	});
	const shown = published.filter((post) => directOf.has(post.channelId));
	const inRange: PublishedPost[] = [];
	const before: PublishedPost[] = [];
	for (const post of shown) {
		(post.publishedAt.getTime() >= rangeStart ? inRange : before).push(post);
	}
	const capped =
		inRange.length > POSTS_PER_RANGE_CAP || before.length > POSTS_PER_RANGE_CAP;
	const current = inRange.slice(0, POSTS_PER_RANGE_CAP);
	const previous = before.slice(0, POSTS_PER_RANGE_CAP);
	const readings = await listLatestPostReadings(workspaceId, [
		...current.map((post) => post.postId),
		...previous.map((post) => post.postId),
	]);
	const isDirect = (post: PublishedPost) =>
		(post.publishedVia ?? (directOf.get(post.channelId) ? "api" : "buffer")) ===
		"api";
	const total = (posts: PublishedPost[], key: keyof Counts) =>
		sumOf(
			posts
				.filter(isDirect)
				.map((post) => readings.get(post.postId)?.[key] ?? null),
		);
	const channelRows = await buildChannelRows({
		workspaceId,
		channels,
		current: current.filter(isDirect),
		readings,
		rangeStart: new Date(rangeStart),
		rangeDays,
		deps,
	});
	const profileRows =
		profile === "all"
			? buildProfileRows(await listProfiles(workspaceId), channelRows)
			: [];
	return {
		rangeDays,
		tzOffsetMinutes,
		posts: current.map((post): InsightsPost => {
			const direct = isDirect(post);
			const reading = direct ? readings.get(post.postId) : undefined;
			return {
				postId: post.postId,
				channelId: post.channelId,
				caption: post.caption,
				publishedAt: post.publishedAt.toISOString(),
				publishDay: localDayOf(post.publishedAt.getTime(), tzOffsetMinutes),
				externalUrl: webUrlOrNull(post.externalUrl),
				publishedVia: direct ? "api" : "buffer",
				hasReading: reading !== undefined,
				views: reading?.views ?? null,
				likes: reading?.likes ?? null,
				comments: reading?.comments ?? null,
			};
		}),
		days: buildDays({
			posts: current,
			isDirect,
			readings,
			rangeStartMs: rangeStart,
			nowMs: now.getTime(),
			offset: tzOffsetMinutes,
		}),
		channels: channelRows,
		profiles: profileRows,
		youtube: await buildYoutube({
			workspaceId,
			channels,
			posts: current.filter(isDirect),
		}),
		generatedAt: now.toISOString(),
		tiles: [
			{
				key: "views",
				value: total(current, "views"),
				previous: total(previous, "views"),
			},
			{
				key: "likes",
				value: total(current, "likes"),
				previous: total(previous, "likes"),
			},
			{
				key: "comments",
				value: total(current, "comments"),
				previous: total(previous, "comments"),
			},
			{ key: "posts", value: current.length, previous: previous.length },
		],
		capped,
	};
}

function buildProfileRows(
	profiles: { id: string }[],
	channelRows: InsightsChannel[],
): InsightsProfile[] {
	if (profiles.length < 2) return [];
	return profiles.map((profile) => {
		const rows = channelRows.filter((row) => row.profileId === profile.id);
		return {
			profileId: profile.id,
			channels: rows.length,
			views: sumOf(rows.map((row) => row.views)),
			likes: sumOf(rows.map((row) => row.likes)),
			comments: sumOf(rows.map((row) => row.comments)),
		};
	});
}

/** Whether the channel's adapter gives metrics. An adapter that is not listed counts as no metrics. */
function givesMetrics(channel: ChannelRef, deps: InsightsDeps): boolean {
	try {
		return (deps.adapterOf ?? getAdapter)(channel.provider, deps.env)
			.capabilities.metrics;
	} catch {
		return false;
	}
}

async function buildChannelRows(args: {
	workspaceId: string;
	channels: ChannelRef[];
	current: PublishedPost[];
	readings: Map<string, Counts>;
	rangeStart: Date;
	rangeDays: RangeDays;
	deps: InsightsDeps;
}): Promise<InsightsChannel[]> {
	const { workspaceId, channels } = args;
	const reading = channels.filter(
		(channel) =>
			channel.publishVia === "api" && givesMetrics(channel, args.deps),
	);
	const ids = reading.map((channel) => channel.id);
	const [synced, followers, paused] = await Promise.all([
		latestSyncByChannel(workspaceId, ids),
		listFollowers(workspaceId, ids, args.rangeStart),
		listPausedChannels(workspaceId, ids),
	]);
	const postsOf = new Map<string, PublishedPost[]>();
	for (const post of args.current) {
		postsOf.set(post.channelId, [...(postsOf.get(post.channelId) ?? []), post]);
	}
	const base = (channel: ChannelRef) => ({
		channelId: channel.id,
		profileId: channel.profileId,
		platform: channel.platform,
		handle: channel.handle,
		paused: false,
		views: null,
		likes: null,
		comments: null,
		followers: null,
		followersChange: null,
		lastSyncAt: null,
	});
	return channels.map((channel): InsightsChannel => {
		if (channel.publishVia === "buffer") {
			return { ...base(channel), kind: "buffer" };
		}
		if (!givesMetrics(channel, args.deps)) {
			return { ...base(channel), kind: "unavailable" };
		}
		const lastSync = synced.get(channel.id);
		const isPaused =
			channel.status === "reconnect_needed" || paused.has(channel.id);
		if (!lastSync && !isPaused) {
			return { ...base(channel), kind: "first_sync" };
		}
		const total = (key: keyof Counts) =>
			sumOf(
				(postsOf.get(channel.id) ?? []).map(
					(post) => args.readings.get(post.postId)?.[key] ?? null,
				),
			);
		const count = followers.get(channel.id);
		return {
			...base(channel),
			kind: "numbers",
			paused: isPaused,
			views: total("views"),
			likes: total("likes"),
			comments: total("comments"),
			followers: count?.current ?? null,
			followersChange: count?.change ?? null,
			lastSyncAt: lastSync?.toISOString() ?? null,
		};
	});
}
