import { getDb } from "@app/db";
import { z } from "zod";
import { latestSyncByChannel } from "./channel-rows";
import { syncedText } from "./format";

const IdRow = z.object({ id: z.uuid() });

/**
 * Needs a DB scope. The "Synced 2 hours ago" text of each direct channel that has a sample, for the
 * Channels page. Other channels are left out; Buffer channels keep their own text.
 */
export async function lastSyncByChannel(
	workspaceId: string,
	channelIds: string[],
	now: Date = new Date(),
): Promise<Map<string, string>> {
	const texts = new Map<string, string>();
	const valid = channelIds.filter((id) => z.uuid().safeParse(id).success);
	if (valid.length === 0) return texts;
	const direct = await getDb().query(
		"SELECT id FROM channel WHERE workspace_id = $1 AND id = ANY($2::uuid[]) AND publish_via = 'api'",
		[workspaceId, valid],
	);
	const ids = direct.rows.map((row) => IdRow.parse(row).id);
	const synced = await latestSyncByChannel(workspaceId, ids);
	for (const [id, at] of synced) {
		texts.set(id, syncedText(at.getTime(), now.getTime()));
	}
	return texts;
}
