import { getDb } from "@app/db";
import { z } from "zod";

export type VideoLinkNote = {
	videoId: string;
	label: string;
	expiresAt: string;
};

const Row = z.object({
	video_id: z.uuid(),
	label: z.string(),
	expires_at: z.date(),
});

/**
 * The live public link of each video of the workspace that has one. When a video has several, the
 * one that ends last. Expired rows are ignored.
 */
export async function listVideoLinks(
	workspaceId: string,
	now: () => Date = () => new Date(),
): Promise<VideoLinkNote[]> {
	const result = await getDb().query(
		`SELECT DISTINCT ON (video_id) video_id, label, expires_at
		FROM video_public_link
		WHERE workspace_id = $1 AND expires_at > $2
		ORDER BY video_id, expires_at DESC`,
		[workspaceId, now()],
	);
	return result.rows.map((raw) => {
		const row = Row.parse(raw);
		return {
			videoId: row.video_id,
			label: row.label,
			expiresAt: row.expires_at.toISOString(),
		};
	});
}
