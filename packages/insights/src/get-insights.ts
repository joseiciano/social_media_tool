import { listChannels } from "@app/connections";
import { getDb } from "@app/db";
import { listPublishedPosts, type PublishedPost } from "@app/scheduler";
import { assertProfileInWorkspace } from "@app/workspace";
import { z } from "zod";
import { type RangeDays, RangeDaysSchema, type TileKey } from "./format";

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

export type InsightsResult = {
	rangeDays: RangeDays;
	/** Filled by the By post ticket. */
	posts: never[];
	tiles: InsightsTile[];
	/** Filled by the By channel ticket. */
	channels: never[];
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
 * channels only; a total where no post gave a value is null. Rejects with `ProfileNotFoundError`
 * for a profile id that is not in the workspace.
 */
export async function getInsights(
	input: GetInsightsInput,
	now: Date = new Date(),
): Promise<InsightsResult> {
	const { workspaceId, profile, rangeDays } = GetInsightsInput.parse(input);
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
	return {
		rangeDays,
		posts: [],
		channels: [],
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
