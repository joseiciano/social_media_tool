import { getDb } from "@app/db";
import { z } from "zod";
import { PostChangedError } from "./errors";

export const POST_STATUSES = [
	"scheduled",
	"publishing",
	"published",
	"failed",
	"cancelled",
] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

export const POST_ERROR_KINDS = [
	"check_failed",
	"permanent",
	"reconnect_needed",
	"unknown_outcome",
	"stopped",
	"video_missing",
] as const;
export type PostErrorKind = (typeof POST_ERROR_KINDS)[number];

export type PostRecord = {
	id: string;
	workspaceId: string;
	channelId: string;
	videoId: string | null;
	videoName: string;
	caption: string;
	options: unknown;
	scheduledAt: Date;
	status: PostStatus;
	version: number;
	idempotencyKey: string;
	submissionId: string;
	attempts: number;
	errorKind: PostErrorKind | null;
	errorMessage: string | null;
	externalPostId: string | null;
	externalUrl: string | null;
	publishedAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
};

const POST_COLUMNS = `id, workspace_id, channel_id, video_id, video_name, caption, options, scheduled_at,
	status, version, idempotency_key, submission_id, attempts, error_kind, error_message,
	external_post_id, external_url, published_at, created_at, updated_at`;

const PostRow = z.object({
	id: z.uuid(),
	workspace_id: z.uuid(),
	channel_id: z.uuid(),
	video_id: z.uuid().nullable(),
	video_name: z.string(),
	caption: z.string(),
	options: z.unknown(),
	scheduled_at: z.date(),
	status: z.enum(POST_STATUSES),
	version: z.number().int(),
	idempotency_key: z.string(),
	submission_id: z.uuid(),
	attempts: z.number().int(),
	error_kind: z.enum(POST_ERROR_KINDS).nullable(),
	error_message: z.string().nullable(),
	external_post_id: z.string().nullable(),
	external_url: z.string().nullable(),
	published_at: z.date().nullable(),
	created_at: z.date(),
	updated_at: z.date(),
});

function toPostRecord(row: unknown): PostRecord {
	const r = PostRow.parse(row);
	return {
		id: r.id,
		workspaceId: r.workspace_id,
		channelId: r.channel_id,
		videoId: r.video_id,
		videoName: r.video_name,
		caption: r.caption,
		options: r.options,
		scheduledAt: r.scheduled_at,
		status: r.status,
		version: r.version,
		idempotencyKey: r.idempotency_key,
		submissionId: r.submission_id,
		attempts: r.attempts,
		errorKind: r.error_kind,
		errorMessage: r.error_message,
		externalPostId: r.external_post_id,
		externalUrl: r.external_url,
		publishedAt: r.published_at,
		createdAt: r.created_at,
		updatedAt: r.updated_at,
	};
}

export type NewPost = {
	workspaceId: string;
	channelId: string;
	videoId: string | null;
	videoName: string;
	caption: string;
	options: unknown;
	scheduledAt: Date;
	submissionId: string;
	/** Default: a new UUID. Never changed after the insert. */
	idempotencyKey?: string;
};

/**
 * Insert one `scheduled` post at version 1. The caller has already checked that the channel and
 * the video belong to `workspaceId` (the foreign keys alone do not bind the workspace).
 */
export async function insertPost(input: NewPost): Promise<PostRecord> {
	const result = await getDb().query(
		`INSERT INTO post (workspace_id, channel_id, video_id, video_name, caption, options, scheduled_at, submission_id, idempotency_key)
		VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, COALESCE($9, gen_random_uuid()::text))
		RETURNING ${POST_COLUMNS}`,
		[
			input.workspaceId,
			input.channelId,
			input.videoId,
			input.videoName,
			input.caption,
			JSON.stringify(input.options ?? {}),
			input.scheduledAt,
			input.submissionId,
			input.idempotencyKey ?? null,
		],
	);
	return toPostRecord(result.rows[0]);
}

/** One post of the workspace, or null. */
export async function getPost(
	workspaceId: string,
	postId: string,
): Promise<PostRecord | null> {
	const result = await getDb().query(
		`SELECT ${POST_COLUMNS} FROM post WHERE id = $1 AND workspace_id = $2`,
		[postId, workspaceId],
	);
	return result.rows[0] ? toPostRecord(result.rows[0]) : null;
}

/** Whether the post exists in the workspace, is `scheduled` and has this version. */
export async function isPostCurrent(
	workspaceId: string,
	postId: string,
	version: number,
): Promise<boolean> {
	const result = await getDb().query(
		"SELECT 1 FROM post WHERE id = $1 AND workspace_id = $2 AND status = 'scheduled' AND version = $3",
		[postId, workspaceId, version],
	);
	return result.rows.length === 1;
}

/**
 * `scheduled` to `publishing` for this version. `attempts` rises only when the status was
 * `scheduled`, so a second claim of a `publishing` post (a retried step) keeps the count.
 * Returns null when the post was cancelled, rescheduled, finished or deleted meanwhile.
 */
export async function claimPost(input: {
	workspaceId: string;
	postId: string;
	version: number;
}): Promise<PostRecord | null> {
	const result = await getDb().query(
		`UPDATE post
		SET status = 'publishing',
			attempts = attempts + CASE WHEN status = 'scheduled' THEN 1 ELSE 0 END,
			updated_at = now()
		WHERE id = $1 AND workspace_id = $2 AND version = $3 AND status IN ('scheduled', 'publishing')
		RETURNING ${POST_COLUMNS}`,
		[input.postId, input.workspaceId, input.version],
	);
	return result.rows[0] ? toPostRecord(result.rows[0]) : null;
}

/** `publishing` to `published`. Throws `PostChangedError` when the post is not `publishing` at this version. */
export async function markPublished(input: {
	workspaceId: string;
	postId: string;
	version: number;
	externalPostId: string;
	externalUrl: string | null;
	now?: Date;
}): Promise<PostRecord> {
	const result = await getDb().query(
		`UPDATE post
		SET status = 'published', external_post_id = $4, external_url = $5, published_at = $6,
			error_kind = NULL, error_message = NULL, updated_at = now()
		WHERE id = $1 AND workspace_id = $2 AND status = 'publishing' AND version = $3
		RETURNING ${POST_COLUMNS}`,
		[
			input.postId,
			input.workspaceId,
			input.version,
			input.externalPostId,
			input.externalUrl,
			input.now ?? new Date(),
		],
	);
	if (!result.rows[0]) throw new PostChangedError();
	return toPostRecord(result.rows[0]);
}

/** `scheduled` to `cancelled`. Throws `PostChangedError` when the post is not `scheduled` (or, with `version`, not at that version). */
export async function cancelPost(input: {
	workspaceId: string;
	postId: string;
	version?: number;
}): Promise<PostRecord> {
	const result = await getDb().query(
		`UPDATE post SET status = 'cancelled', updated_at = now()
		WHERE id = $1 AND workspace_id = $2 AND status = 'scheduled' AND ($3::integer IS NULL OR version = $3)
		RETURNING ${POST_COLUMNS}`,
		[input.postId, input.workspaceId, input.version ?? null],
	);
	if (!result.rows[0]) throw new PostChangedError();
	return toPostRecord(result.rows[0]);
}
