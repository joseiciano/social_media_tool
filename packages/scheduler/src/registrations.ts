import { getDb } from "@app/db";
import { z } from "zod";

const CountRow = z.object({ id: z.uuid(), n: z.coerce.number().int() });

/** Scheduled and publishing posts per channel, for the Channels page. A channel with none is left out. */
export async function queuedPostsByChannel(
	workspaceId: string,
	channelIds: string[],
): Promise<Map<string, number>> {
	return countBy("channel_id", workspaceId, channelIds);
}

/** Scheduled and publishing posts per video, for media-library's delete check. A video with none is left out. */
export async function activePostsByVideo(
	workspaceId: string,
	videoIds: string[],
): Promise<Map<string, number>> {
	return countBy("video_id", workspaceId, videoIds);
}

async function countBy(
	column: "channel_id" | "video_id",
	workspaceId: string,
	ids: string[],
): Promise<Map<string, number>> {
	const counts = new Map<string, number>();
	const valid = ids.filter((id) => z.uuid().safeParse(id).success);
	if (valid.length === 0) return counts;
	const result = await getDb().query(
		`SELECT ${column} AS id, count(*) AS n FROM post
		WHERE workspace_id = $1 AND ${column} = ANY($2::uuid[]) AND status IN ('scheduled', 'publishing')
		GROUP BY ${column}`,
		[workspaceId, valid],
	);
	for (const row of result.rows) {
		const parsed = CountRow.parse(row);
		counts.set(parsed.id, parsed.n);
	}
	return counts;
}
