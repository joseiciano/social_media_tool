import { getDb } from "@app/db";
import { logLinkEvent } from "./link-log";

/**
 * Delete every public link of one owner in the workspace. Safe to call twice: the second call
 * finds nothing. Returns how many links it deleted.
 */
export async function releasePublicLinks(input: {
	workspaceId: string;
	linkOwner: string;
	jobId?: string | undefined;
}): Promise<number> {
	const result = await getDb().query(
		"DELETE FROM video_public_link WHERE workspace_id = $1 AND owner_key = $2 RETURNING id",
		[input.workspaceId, input.linkOwner],
	);
	logLinkEvent("video_link_released", {
		workspaceId: input.workspaceId,
		count: result.rows.length,
		jobId: input.jobId,
	});
	return result.rows.length;
}
