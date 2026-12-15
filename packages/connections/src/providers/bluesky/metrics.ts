import { z } from "zod";
import type {
	AccountMetrics,
	AdapterCtx,
	Cred,
	PostMetrics,
} from "../../contract/types";
import { PermanentError } from "../../errors";
import { vendorCall } from "./publish";
import type { BlueskySecret } from "./secret";
import { REFUSED } from "./service-auth";
import { typedErrorOfResponse } from "./vendor-errors";

export const APPVIEW = "https://public.api.bsky.app";

/** `app.bsky.feed.getPosts` takes at most 25 URIs. */
export const GET_POSTS_MAX = 25;

const Count = z.number().int().nonnegative().optional();

const PostsReply = z.object({
	posts: z.array(
		z.object({
			uri: z.string(),
			likeCount: Count,
			replyCount: Count,
			repostCount: Count,
			quoteCount: Count,
		}),
	),
});

const ProfileReply = z.object({ followersCount: Count });

type Fetch = typeof fetch;

function unreadable(): PermanentError {
	return new PermanentError({
		message: "Bluesky sent an answer the app cannot read.",
		userMessage: "Bluesky sent an answer the app cannot read.",
	});
}

async function readJson<S extends z.ZodType>(
	response: Response,
	schema: S,
): Promise<z.infer<S>> {
	let body: unknown;
	try {
		body = await response.json();
	} catch {
		throw unreadable();
	}
	const parsed = schema.safeParse(body);
	if (!parsed.success) throw unreadable();
	return parsed.data;
}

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

async function getPosts(
	fetch: Fetch,
	uris: string[],
	nowMs: number,
): Promise<z.infer<typeof PostsReply>["posts"]> {
	const query = new URLSearchParams();
	for (const uri of uris) query.append("uris", uri);
	const response = await fetch(
		`${APPVIEW}/xrpc/app.bsky.feed.getPosts?${query}`,
	);
	if (!response.ok) {
		await response.body?.cancel();
		throw typedErrorOfResponse(response, nowMs, REFUSED);
	}
	return (await readJson(response, PostsReply)).posts;
}

/**
 * Counts for the given posts from the public AppView, with no token. A post the AppView does not
 * return (deleted) has every count null. Results follow the order of `externalPostIds`.
 */
export async function fetchPostMetrics(
	ctx: AdapterCtx,
	cred: Cred<BlueskySecret>,
	externalPostIds: string[],
): Promise<PostMetrics[]> {
	const unique = [...new Set(externalPostIds)];
	return vendorCall(ctx, cred.secret, async ({ recorded }) => {
		const found = new Map<string, PostMetrics>();
		for (let start = 0; start < unique.length; start += GET_POSTS_MAX) {
			const posts = await getPosts(
				recorded.fetch,
				unique.slice(start, start + GET_POSTS_MAX),
				ctx.now().getTime(),
			);
			for (const post of posts) {
				found.set(post.uri, {
					...noCounts(post.uri),
					likes: post.likeCount ?? 0,
					comments: post.replyCount ?? 0,
					shares: (post.repostCount ?? 0) + (post.quoteCount ?? 0),
				});
			}
		}
		return externalPostIds.map((id) => found.get(id) ?? noCounts(id));
	});
}

/** The follower count from `app.bsky.actor.getProfile` on the public AppView, with no token. */
export async function fetchAccountMetrics(
	ctx: AdapterCtx,
	cred: Cred<BlueskySecret>,
): Promise<AccountMetrics> {
	return vendorCall(ctx, cred.secret, async ({ recorded }) => {
		const query = new URLSearchParams({ actor: cred.secret.did });
		const fetchProfile: Fetch = recorded.fetch;
		const response = await fetchProfile(
			`${APPVIEW}/xrpc/app.bsky.actor.getProfile?${query}`,
		);
		if (!response.ok) {
			await response.body?.cancel();
			throw typedErrorOfResponse(response, ctx.now().getTime(), REFUSED);
		}
		const { followersCount } = await readJson(response, ProfileReply);
		return { followers: followersCount ?? null, audience: null };
	});
}
