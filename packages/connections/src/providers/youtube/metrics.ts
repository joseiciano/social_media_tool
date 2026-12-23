import { z } from "zod";
import type {
	AccountMetrics,
	AdapterCtx,
	Cred,
	PostMetrics,
} from "../../contract/types";
import {
	CHANNELS_URL,
	googleFetch,
	parseGoogle,
	typedErrorOfResponse,
	VIDEOS_URL,
} from "./google";
import type { YoutubeSecret } from "./secret";

/** `videos.list` takes at most 50 ids per call, for 1 quota unit. */
export const VIDEOS_LIST_MAX = 50;

/** Google sends counts as strings of digits; a hidden or absent count is left out. */
const Count = z
	.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()])
	.transform(Number)
	.optional();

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
			}),
		)
		.optional(),
});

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
 * The Analytics fields and `shares` stay null until ticket 09.
 */
export async function fetchPostMetrics(
	ctx: AdapterCtx,
	cred: Cred<YoutubeSecret>,
	externalPostIds: string[],
): Promise<PostMetrics[]> {
	const unique = [...new Set(externalPostIds)];
	const found = new Map<string, PostMetrics>();
	for (let start = 0; start < unique.length; start += VIDEOS_LIST_MAX) {
		const url = new URL(VIDEOS_URL);
		url.searchParams.set("part", "statistics");
		url.searchParams.set(
			"id",
			unique.slice(start, start + VIDEOS_LIST_MAX).join(","),
		);
		url.searchParams.set("maxResults", String(VIDEOS_LIST_MAX));
		const response = await readList(ctx, url, cred.secret.accessToken);
		const reply = await parseGoogle(response, VideosReply);
		for (const item of reply.items ?? []) {
			found.set(item.id, {
				...noCounts(item.id),
				views: item.statistics?.viewCount ?? null,
				likes: item.statistics?.likeCount ?? null,
				comments: item.statistics?.commentCount ?? null,
			});
		}
	}
	return externalPostIds.map((id) => found.get(id) ?? noCounts(id));
}

/** `followers` is the channel's `subscriberCount`, null when the channel hides it. `audience` stays null until ticket 09. */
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
	return {
		followers: hidden ? null : (statistics?.subscriberCount ?? null),
		audience: null,
	};
}
