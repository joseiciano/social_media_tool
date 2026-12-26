import { z } from "zod";
import type {
	AccountMetrics,
	AdapterCtx,
	Cred,
	PostMetrics,
} from "../../contract/types";
import { quoteVideoIds } from "./big-ids";
import type { TikTokSecret } from "./secret";
import {
	bearerAuthorization,
	callTikTok,
	USER_INFO_URL,
	VIDEO_QUERY_URL,
} from "./tiktok-api";

/** `POST /v2/video/query/` takes at most 20 video ids per request. */
export const VIDEO_QUERY_MAX = 20;

const VIDEO_FIELDS = "id,view_count,like_count,comment_count,share_count";

/** A count TikTok leaves out or sends in a shape we do not know is null, not a failed call. */
const Count = z.number().int().nonnegative().optional().catch(undefined);

const VideosAnswer = z.object({
	data: z.object({
		videos: z
			.array(
				z.object({
					id: z.string(),
					view_count: Count,
					like_count: Count,
					comment_count: Count,
					share_count: Count,
				}),
			)
			.optional(),
	}),
});

const UserAnswer = z.object({
	data: z.object({
		user: z.object({ follower_count: Count }),
	}),
});

const NO_PUBLIC_ID = "publish:";

function emptyRecord(externalPostId: string): PostMetrics {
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

/**
 * Counts for the given post ids: one record per distinct id, in input order, 20 ids per request. TikTok returns only
 * public posts, so a `publish:` id (TikTok gave no public id; it is not sent) and an id TikTok does not return give a record with
 * every metric null.
 */
export async function fetchPostMetrics(
	ctx: AdapterCtx,
	cred: Cred<TikTokSecret>,
	externalPostIds: string[],
): Promise<PostMetrics[]> {
	const ids = [...new Set(externalPostIds)];
	const queryable = ids.filter((id) => !id.startsWith(NO_PUBLIC_ID));
	const found = new Map<string, PostMetrics>();
	for (let start = 0; start < queryable.length; start += VIDEO_QUERY_MAX) {
		const batch = queryable.slice(start, start + VIDEO_QUERY_MAX);
		const asked = new Set(batch);
		const answer = await callTikTok(
			ctx,
			{
				url: `${VIDEO_QUERY_URL}?fields=${VIDEO_FIELDS}`,
				method: "POST",
				headers: {
					authorization: bearerAuthorization(cred.secret.accessToken),
					"content-type": "application/json; charset=UTF-8",
				},
				body: JSON.stringify({ filters: { video_ids: batch } }),
				prepareText: quoteVideoIds,
			},
			VideosAnswer,
		);
		for (const video of answer.data.videos ?? []) {
			if (!asked.has(video.id)) continue;
			found.set(video.id, {
				...emptyRecord(video.id),
				views: video.view_count ?? null,
				likes: video.like_count ?? null,
				comments: video.comment_count ?? null,
				shares: video.share_count ?? null,
			});
		}
	}
	return ids.map((id) => found.get(id) ?? emptyRecord(id));
}

/** The account's follower count (`user.info.stats`). `audience` is null. */
export async function fetchAccountMetrics(
	ctx: AdapterCtx,
	cred: Cred<TikTokSecret>,
): Promise<AccountMetrics> {
	const answer = await callTikTok(
		ctx,
		{
			url: `${USER_INFO_URL}?fields=follower_count`,
			headers: { authorization: bearerAuthorization(cred.secret.accessToken) },
		},
		UserAnswer,
	);
	return { followers: answer.data.user.follower_count ?? null, audience: null };
}
