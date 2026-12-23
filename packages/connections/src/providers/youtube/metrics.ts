import { z } from "zod";
import type {
	AccountMetrics,
	AdapterCtx,
	Cred,
	PostMetrics,
} from "../../contract/types";
import {
	ANALYTICS_URL,
	CHANNELS_URL,
	googleFetch,
	parseGoogle,
	typedErrorOfResponse,
	VIDEOS_URL,
} from "./google";
import { pacificDate } from "./quota";
import type { YoutubeSecret } from "./secret";

/** `videos.list` takes at most 50 ids per call, for 1 quota unit. */
export const VIDEOS_LIST_MAX = 50;

/** Google sends counts as strings of digits; a hidden or absent count is left out. */
const Count = z
	.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()])
	.transform(Number)
	.optional()
	.catch(undefined);

const VideosReply = z.object({
	items: z
		.array(
			z.object({
				id: z.string(),
				statistics: z
					.object({
						viewCount: Count,
						likeCount: Count,
						commentCount: Count,
					})
					.optional(),
				snippet: z.object({ publishedAt: z.string().optional() }).optional(),
			}),
		)
		.optional(),
});

/** Columns are read by header name; a row cell is a number, a string (dimension) or null. */
const AnalyticsReply = z.object({
	columnHeaders: z.array(z.object({ name: z.string() })).optional(),
	rows: z
		.array(z.array(z.union([z.string(), z.number(), z.null()])))
		.optional(),
});
type AnalyticsRows = Record<string, string | number | null>[];

/** Used when Google sends no publish date: YouTube's own start, so the report covers all time. */
const EARLIEST_REPORT_DATE = "2005-04-23";
const AUDIENCE_DAYS = 28;

const ChannelReply = z.object({
	items: z
		.array(
			z.object({
				statistics: z
					.object({
						subscriberCount: Count,
						hiddenSubscriberCount: z.boolean().optional(),
					})
					.optional(),
			}),
		)
		.optional(),
});

function noCounts(externalPostId: string): PostMetrics {
	return {
		externalPostId,
		views: null,
		likes: null,
		comments: null,
		shares: null,
		watchMinutes: null,
		averageViewSeconds: null,
		averageViewPercent: null,
	};
}

function rowsOf(reply: z.infer<typeof AnalyticsReply>): AnalyticsRows {
	const names = (reply.columnHeaders ?? []).map((h) => h.name);
	return (reply.rows ?? []).map((row) =>
		Object.fromEntries(names.map((name, i) => [name, row[i] ?? null])),
	);
}

function numberOf(value: string | number | null | undefined): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

async function readAnalytics(
	ctx: AdapterCtx,
	accessToken: string,
	query: Record<string, string>,
): Promise<AnalyticsRows> {
	const url = new URL(ANALYTICS_URL);
	for (const [key, value] of Object.entries(query)) {
		url.searchParams.set(key, value);
	}
	const response = await readList(ctx, url, accessToken);
	return rowsOf(await parseGoogle(response, AnalyticsReply));
}

function daysBefore(date: string, days: number): string {
	const at = new Date(`${date}T00:00:00Z`);
	at.setUTCDate(at.getUTCDate() - days);
	return at.toISOString().slice(0, 10);
}

/** One reports call for one video, from its publish date to today. No rows gives no Analytics values. */
async function readVideoAnalytics(
	ctx: AdapterCtx,
	accessToken: string,
	id: string,
	publishedAt: string | undefined,
): Promise<
	Pick<
		PostMetrics,
		"shares" | "watchMinutes" | "averageViewSeconds" | "averageViewPercent"
	>
> {
	const today = pacificDate(ctx.now());
	const publishedTime = publishedAt ? new Date(publishedAt) : null;
	const published =
		publishedTime && !Number.isNaN(publishedTime.getTime())
			? pacificDate(publishedTime)
			: undefined;
	const startDate =
		published && /^\d{4}-\d{2}-\d{2}$/.test(published) && published <= today
			? published
			: EARLIEST_REPORT_DATE;
	const [row] = await readAnalytics(ctx, accessToken, {
		ids: "channel==MINE",
		startDate,
		endDate: today,
		metrics:
			"shares,estimatedMinutesWatched,averageViewDuration,averageViewPercentage",
		filters: `video==${id}`,
	});
	return {
		shares: numberOf(row?.shares),
		watchMinutes: numberOf(row?.estimatedMinutesWatched),
		averageViewSeconds: numberOf(row?.averageViewDuration),
		averageViewPercent: numberOf(row?.averageViewPercentage),
	};
}

async function readList(
	ctx: AdapterCtx,
	url: URL,
	accessToken: string,
): Promise<Response> {
	const response = await googleFetch(ctx, url.toString(), {
		headers: { authorization: `Bearer ${accessToken}` },
	});
	if (!response.ok) {
		throw await typedErrorOfResponse(response, {
			connecting: false,
			now: ctx.now(),
		});
	}
	return response;
}

/**
 * Views, likes and comments from `videos.list?part=statistics`, 50 ids per call. A hidden or absent
 * count and a video the answer leaves out (deleted) are null. Results follow `externalPostIds`.
 * `shares` and the three Analytics fields come from one Analytics call per found video.
 */
export async function fetchPostMetrics(
	ctx: AdapterCtx,
	cred: Cred<YoutubeSecret>,
	externalPostIds: string[],
): Promise<PostMetrics[]> {
	const unique = [...new Set(externalPostIds)];
	const found = new Map<string, PostMetrics>();
	const publishedAt = new Map<string, string | undefined>();
	for (let start = 0; start < unique.length; start += VIDEOS_LIST_MAX) {
		const url = new URL(VIDEOS_URL);
		url.searchParams.set("part", "snippet,statistics");
		url.searchParams.set(
			"id",
			unique.slice(start, start + VIDEOS_LIST_MAX).join(","),
		);
		const response = await readList(ctx, url, cred.secret.accessToken);
		const reply = await parseGoogle(response, VideosReply);
		for (const item of reply.items ?? []) {
			found.set(item.id, {
				...noCounts(item.id),
				views: item.statistics?.viewCount ?? null,
				likes: item.statistics?.likeCount ?? null,
				comments: item.statistics?.commentCount ?? null,
			});
			publishedAt.set(item.id, item.snippet?.publishedAt);
		}
	}
	for (const [id, post] of found) {
		found.set(id, {
			...post,
			...(await readVideoAnalytics(
				ctx,
				cred.secret.accessToken,
				id,
				publishedAt.get(id),
			)),
		});
	}
	return externalPostIds.map((id) => found.get(id) ?? noCounts(id));
}

/** `followers` is the channel's `subscriberCount`, null when the channel hides it. `audience` is the last 28 days of `viewerPercentage` by age group and gender, `[]` when Google has no rows. */
export async function fetchAccountMetrics(
	ctx: AdapterCtx,
	cred: Cred<YoutubeSecret>,
): Promise<AccountMetrics> {
	const url = new URL(CHANNELS_URL);
	url.searchParams.set("part", "statistics");
	url.searchParams.set("mine", "true");
	const response = await readList(ctx, url, cred.secret.accessToken);
	const statistics = (await parseGoogle(response, ChannelReply)).items?.[0]
		?.statistics;
	const hidden = statistics?.hiddenSubscriberCount === true;
	const today = pacificDate(ctx.now());
	const rows = await readAnalytics(ctx, cred.secret.accessToken, {
		ids: "channel==MINE",
		startDate: daysBefore(today, AUDIENCE_DAYS),
		endDate: today,
		metrics: "viewerPercentage",
		dimensions: "ageGroup,gender",
	});
	const audience = rows.flatMap((row) => {
		const percent = numberOf(row.viewerPercentage);
		return typeof row.ageGroup === "string" &&
			typeof row.gender === "string" &&
			percent !== null
			? [{ ageGroup: row.ageGroup, gender: row.gender, percent }]
			: [];
	});
	return {
		followers: hidden ? null : (statistics?.subscriberCount ?? null),
		audience,
	};
}
