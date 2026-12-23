import { getDb } from "@app/db";
import { z } from "zod";

export const BUFFER_POST_STATUSES = [
	"pending",
	"sent",
	"error",
	"deleted",
] as const;
export type BufferPostStatus = (typeof BUFFER_POST_STATUSES)[number];

export type BufferPostRecord = {
	id: string;
	workspaceId: string;
	channelId: string | null;
	credentialId: string | null;
	bufferPostId: string;
	status: BufferPostStatus;
};

const Row = z.object({
	id: z.string(),
	workspace_id: z.string(),
	channel_id: z.string().nullable(),
	credential_id: z.string().nullable(),
	buffer_post_id: z.string(),
	status: z.enum(BUFFER_POST_STATUSES),
});

const COLUMNS =
	"id, workspace_id, channel_id, credential_id, buffer_post_id, status";

function toRecord(row: unknown): BufferPostRecord {
	const parsed = Row.parse(row);
	return {
		id: parsed.id,
		workspaceId: parsed.workspace_id,
		channelId: parsed.channel_id,
		credentialId: parsed.credential_id,
		bufferPostId: parsed.buffer_post_id,
		status: parsed.status,
	};
}

/** Records a post made at Buffer, `pending`. A second insert of the same Buffer post id changes nothing. Needs a DB scope. */
export async function insertBufferPost(input: {
	workspaceId: string;
	channelId: string;
	credentialId: string;
	bufferPostId: string;
}): Promise<void> {
	await getDb().query(
		`INSERT INTO buffer_post (workspace_id, channel_id, credential_id, buffer_post_id)
		VALUES ($1, $2, $3, $4)
		ON CONFLICT (workspace_id, buffer_post_id) DO NOTHING`,
		[
			input.workspaceId,
			input.channelId,
			input.credentialId,
			input.bufferPostId,
		],
	);
}

/** Sets the status of one recorded post of the workspace. Returns false when no such row exists. */
export async function setBufferPostStatus(input: {
	workspaceId: string;
	bufferPostId: string;
	status: BufferPostStatus;
}): Promise<boolean> {
	const result = await getDb().query(
		`UPDATE buffer_post SET status = $3, updated_at = now()
		WHERE workspace_id = $1 AND buffer_post_id = $2
		RETURNING id`,
		[input.workspaceId, input.bufferPostId, input.status],
	);
	return result.rows.length > 0;
}

export async function getBufferPost(
	workspaceId: string,
	bufferPostId: string,
): Promise<BufferPostRecord | null> {
	const result = await getDb().query(
		`SELECT ${COLUMNS} FROM buffer_post WHERE workspace_id = $1 AND buffer_post_id = $2`,
		[workspaceId, bufferPostId],
	);
	const row = result.rows[0];
	return row ? toRecord(row) : null;
}

/** The workspace's posts that Buffer has not yet reported as sent or failed, oldest first. */
export async function listPendingBufferPosts(
	workspaceId: string,
): Promise<BufferPostRecord[]> {
	const result = await getDb().query(
		`SELECT ${COLUMNS} FROM buffer_post
		WHERE workspace_id = $1 AND status = 'pending'
		ORDER BY created_at, id`,
		[workspaceId],
	);
	return result.rows.map(toRecord);
}
