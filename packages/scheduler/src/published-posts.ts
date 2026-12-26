import { getDb } from "@app/db";
import { z } from "zod";

export const ListPublishedPostsInput = z.object({
	workspaceId: z.uuid(),
	channelId: z.uuid().optional(),
	since: z.date().optional(),
});
export type ListPublishedPostsInput = z.input<typeof ListPublishedPostsInput>;

export type PublishedPost = {
	postId: string;
	channelId: string;
	externalPostId: string;
	externalUrl: string | null;
	publishedAt: Date;
	caption: string;
	publishedVia: "api" | "buffer" | null;
};

const Row = z.object({
	id: z.uuid(),
	channel_id: z.uuid(),
	external_post_id: z.string(),
	external_url: z.string().nullable(),
	published_at: z.date(),
	caption: z.string(),
	published_via: z.enum(["api", "buffer"]).nullable(),
});

/**
 * The `published` posts of a workspace (one account when `channelId` is given), newest first, for
 * the insights module. `since` keeps posts published at or after that time. Needs a DB scope.
 */
export async function listPublishedPosts(
	input: ListPublishedPostsInput,
): Promise<PublishedPost[]> {
	const { workspaceId, channelId, since } =
		ListPublishedPostsInput.parse(input);
	const result = await getDb().query(
		`SELECT id, channel_id, external_post_id, external_url, published_at, caption, published_via FROM post
		WHERE workspace_id = $1 AND status = 'published'
			AND external_post_id IS NOT NULL AND published_at IS NOT NULL
			AND ($2::uuid IS NULL OR channel_id = $2)
			AND ($3::timestamptz IS NULL OR published_at >= $3)
		ORDER BY published_at DESC, id`,
		[workspaceId, channelId ?? null, since ?? null],
	);
	return result.rows.map((raw) => {
		const r = Row.parse(raw);
		return {
			postId: r.id,
			channelId: r.channel_id,
			externalPostId: r.external_post_id,
			externalUrl: r.external_url,
			publishedAt: r.published_at,
			caption: r.caption,
			publishedVia: r.published_via,
		};
	});
}
