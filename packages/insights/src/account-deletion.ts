import { getDb } from "@app/db";
import { z } from "zod";

const CountRow = z.object({ posts: z.number(), accounts: z.number() });

/**
 * The confirmation line for the `insights` entry. Counts distinct posts with a `done` reading and distinct
 * channels with an account sample. No line when both are 0. Needs a DB scope. Logs nothing.
 */
export async function summarizeInsights(
	workspaceId: string,
): Promise<string[]> {
	const result = await getDb().query(
		`SELECT
			(SELECT count(DISTINCT post_id) FROM post_metric_sample WHERE workspace_id = $1 AND state = 'done')::int AS posts,
			(SELECT count(DISTINCT channel_id) FROM channel_metric_sample WHERE workspace_id = $1)::int AS accounts`,
		[workspaceId],
	);
	const { posts, accounts } = CountRow.parse(result.rows[0]);
	const parts: string[] = [];
	if (posts > 0) parts.push(posts === 1 ? "1 post" : `${posts} posts`);
	if (accounts > 0)
		parts.push(accounts === 1 ? "1 account" : `${accounts} accounts`);
	if (parts.length === 0) return [];
	return [`Metric history of ${parts.join(" and ")} is deleted.`];
}
