import { getDb } from "@app/db";
import { z } from "zod";
import { ProfileNotFoundError } from "./profiles";

/**
 * Call in every server function that takes a profile id. Resolves when the profile
 * belongs to the session workspace; rejects with ProfileNotFoundError for another
 * workspace's id, an unknown id and anything that is not a profile id (including "all":
 * resolve "all" before calling).
 */
export async function assertProfileInWorkspace(
	workspaceId: string,
	profileId: string,
): Promise<void> {
	const id = z.uuid().safeParse(profileId);
	if (!id.success) throw new ProfileNotFoundError();
	const result = await getDb().query(
		`SELECT 1 FROM profile WHERE id = $1 AND workspace_id = $2`,
		[id.data, workspaceId],
	);
	if (result.rows.length === 0) throw new ProfileNotFoundError();
}
