import { z } from "zod";
import type {
	AccountMetrics,
	AdapterCtx,
	Cred,
	PostMetrics,
} from "../../contract/types";
import type { XSecret } from "./secret";
import { bearerAuthorization, callX } from "./x-api";

/** `GET /2/tweets` takes at most 100 ids per request. */
export const TWEETS_LOOKUP_MAX = 100;

export const TWEETS_LOOKUP_URL = "https://api.x.com/2/tweets";
export const USERS_URL = "https://api.x.com/2/users";

/** A count X leaves out or sends in a shape we do not know is null, not a failed call. */
const Count = z.number().int().nonnegative().optional().catch(undefined);

const PostsAnswer = z.object({
	data: z
		.array(
			z.object({
				id: z.string(),
				public_metrics: z
					.object({
						impression_count: Count,
						like_count: Count,
						reply_count: Count,
						retweet_count: Count,
						quote_count: Count,
					})
					.optional()
					.catch(undefined),
			}),
		)
		.optional(),
});

const UserAnswer = z.object({
	data: z.object({
		public_metrics: z
			.object({ followers_count: Count })
			.optional()
			.catch(undefined),
	}),
});

function sharesOf(
	retweets: number | undefined,
	quotes: number | undefined,
): number | null {
	if (retweets === undefined && quotes === undefined) return null;
	return (retweets ?? 0) + (quotes ?? 0);
}

/**
 * Counts for the given post ids, in input order (each id once). Up to 100 ids per request, priced 5 per id asked
 * and checked against the metrics limit (80%) before each request. A post X does not return is left out.
 */
export async function fetchPostMetrics(
	ctx: AdapterCtx,
	cred: Cred<XSecret>,
	externalPostIds: string[],
): Promise<PostMetrics[]> {
	const ids = [...new Set(externalPostIds)];
	const found = new Map<string, PostMetrics>();
	for (let start = 0; start < ids.length; start += TWEETS_LOOKUP_MAX) {
		const batch = ids.slice(start, start + TWEETS_LOOKUP_MAX);
		const asked = new Set(batch);
		const query = new URLSearchParams({
			ids: batch.join(","),
			"tweet.fields": "public_metrics",
		});
		const answer = await callX(
			ctx,
			{
				url: `${TWEETS_LOOKUP_URL}?${query.toString().replaceAll("%2C", ",")}`,
				headers: {
					authorization: bearerAuthorization(cred.secret.accessToken),
				},
				cost: { item: "post_read", units: batch.length, guard: "metrics" },
			},
			PostsAnswer,
		);
		for (const post of answer.data ?? []) {
			if (!asked.has(post.id)) continue;
			const counts = post.public_metrics;
			found.set(post.id, {
				externalPostId: post.id,
				views: counts?.impression_count ?? null,
				likes: counts?.like_count ?? null,
				comments: counts?.reply_count ?? null,
				shares: sharesOf(counts?.retweet_count, counts?.quote_count),
				watchMinutes: null,
				averageViewSeconds: null,
				averageViewPercent: null,
			});
		}
	}
	return ids.flatMap((id) => {
		const post = found.get(id);
		return post ? [post] : [];
	});
}

/** The account's follower count, priced 10 and checked against the metrics limit (80%). `audience` is null. */
export async function fetchAccountMetrics(
	ctx: AdapterCtx,
	cred: Cred<XSecret>,
): Promise<AccountMetrics> {
	const answer = await callX(
		ctx,
		{
			url: `${USERS_URL}/${encodeURIComponent(cred.externalAccountId)}?user.fields=public_metrics`,
			headers: { authorization: bearerAuthorization(cred.secret.accessToken) },
			cost: { item: "user_read", guard: "metrics" },
		},
		UserAnswer,
	);
	return {
		followers: answer.data.public_metrics?.followers_count ?? null,
		audience: null,
	};
}
