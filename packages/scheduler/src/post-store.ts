import { getDb } from "@app/db";
import { z } from "zod";
import { DuplicatePostError, PostChangedError } from "./errors";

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
	publishedVia: "api" | "buffer";
	now?: Date;
}): Promise<PostRecord> {
	const result = await getDb().query(
		`UPDATE post
		SET status = 'published', external_post_id = $4, external_url = $5, published_at = $6,
			published_via = $7, error_kind = NULL, error_message = NULL, updated_at = now()
		WHERE id = $1 AND workspace_id = $2 AND status = 'publishing' AND version = $3
		RETURNING ${POST_COLUMNS}`,
		[
			input.postId,
			input.workspaceId,
			input.version,
			input.externalPostId,
			input.externalUrl,
			input.now ?? new Date(),
			input.publishedVia,
		],
	);
	if (!result.rows[0]) throw new PostChangedError();
	return toPostRecord(result.rows[0]);
}

/** `scheduled` to `cancelled`. Throws `PostChangedError` when the post is not `scheduled` (or, with `version`, not at that version). */
export async function cancelPostRow(input: {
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

/** The platform of the post's channel, for a log line. Null when the channel is gone. */
export async function platformOfPost(
	workspaceId: string,
	channelId: string,
): Promise<string | null> {
	const result = await getDb().query(
		"SELECT platform FROM channel WHERE id = $1 AND workspace_id = $2",
		[channelId, workspaceId],
	);
	const platform = result.rows[0]?.platform;
	return typeof platform === "string" ? platform : null;
}

/** `scheduled` at `version` to the new time and `version` + 1. Throws `PostChangedError` when the post is not `scheduled` at that version. */
export async function moveScheduledPost(input: {
	workspaceId: string;
	postId: string;
	version: number;
	scheduledAt: Date;
}): Promise<void> {
	const result = await getDb().query(
		`UPDATE post SET scheduled_at = $4, version = version + 1, updated_at = now()
		WHERE id = $1 AND workspace_id = $2 AND status = 'scheduled' AND version = $3
		RETURNING id`,
		[input.postId, input.workspaceId, input.version, input.scheduledAt],
	);
	if (!result.rows[0]) throw new PostChangedError();
}

/** Undo of `moveScheduledPost` when the new job did not start: puts the old time and version back. */
export async function restoreScheduledPost(input: {
	workspaceId: string;
	postId: string;
	newVersion: number;
	version: number;
	scheduledAt: Date;
}): Promise<void> {
	await getDb().query(
		`UPDATE post SET scheduled_at = $5, version = $4, updated_at = now()
		WHERE id = $1 AND workspace_id = $2 AND status = 'scheduled' AND version = $3`,
		[
			input.postId,
			input.workspaceId,
			input.newVersion,
			input.version,
			input.scheduledAt,
		],
	);
}

/** `failed` at `version` to `scheduled` at `scheduledAt` and `version` + 1; error fields cleared, `attempts` and `idempotency_key` kept. Throws `PostChangedError` when the post is not `failed` at that version. */
export async function requeueFailedPost(input: {
	workspaceId: string;
	postId: string;
	version: number;
	scheduledAt: Date;
}): Promise<PostRecord> {
	const result = await getDb().query(
		`UPDATE post
		SET status = 'scheduled', scheduled_at = $4, version = version + 1,
			error_kind = NULL, error_message = NULL, updated_at = now()
		WHERE id = $1 AND workspace_id = $2 AND status = 'failed' AND version = $3
		RETURNING ${POST_COLUMNS}`,
		[input.postId, input.workspaceId, input.version, input.scheduledAt],
	);
	if (!result.rows[0]) throw new PostChangedError();
	return toPostRecord(result.rows[0]);
}

/** Undo of `requeueFailedPost` when the new job did not start: the post is `failed` again with its old kind, sentence, time and version. */
export async function restoreFailedPost(input: {
	workspaceId: string;
	postId: string;
	newVersion: number;
	version: number;
	scheduledAt: Date;
	errorKind: PostErrorKind | null;
	errorMessage: string | null;
}): Promise<void> {
	await getDb().query(
		`UPDATE post
		SET status = 'failed', scheduled_at = $5, version = $4, error_kind = $6, error_message = $7, updated_at = now()
		WHERE id = $1 AND workspace_id = $2 AND status = 'scheduled' AND version = $3`,
		[
			input.postId,
			input.workspaceId,
			input.newVersion,
			input.version,
			input.scheduledAt,
			input.errorKind,
			input.errorMessage,
		],
	);
}

export type ScheduledPostInput = {
	id: string;
	workspaceId: string;
	channelId: string;
	videoId: string;
	caption: string;
	options: unknown;
	scheduledAt: Date;
	submissionId: string;
};

/**
 * Insert one `scheduled` post at version 1. The workspace, the video (`ready`) and the channel's profile
 * match are part of the statement, so a client id is checked where it is used. `video_name` comes from the video row.
 * Throws `DuplicatePostError` when the (`submission_id`, `channel_id`) pair has a post, and returns null when the statement matched no channel and video.
 */
export async function insertScheduledPost(
	input: ScheduledPostInput,
): Promise<PostRecord | null> {
	const result = await getDb().query(
		`INSERT INTO post (id, workspace_id, channel_id, video_id, video_name, caption, options, scheduled_at, submission_id, idempotency_key)
		SELECT $1, $2, c.id, v.id, v.name, $5, $6::jsonb, $7, $8, $9
		FROM channel c
		JOIN video v ON v.workspace_id = c.workspace_id
		JOIN workspace w ON w.id = c.workspace_id
		WHERE c.id = $3 AND c.workspace_id = $2
			AND v.id = $4 AND v.workspace_id = $2 AND v.status = 'ready'
			AND c.profile_id = v.profile_id
			AND w.deletion_requested_at IS NULL
		ON CONFLICT (submission_id, channel_id) DO NOTHING
		RETURNING ${POST_COLUMNS}`,
		[
			input.id,
			input.workspaceId,
			input.channelId,
			input.videoId,
			input.caption,
			JSON.stringify(input.options ?? {}),
			input.scheduledAt,
			input.submissionId,
			crypto.randomUUID(),
		],
	);
	if (result.rows[0]) return toPostRecord(result.rows[0]);
	const existing = await getPostBySubmission(
		input.workspaceId,
		input.submissionId,
		input.channelId,
	);
	if (existing) throw new DuplicatePostError();
	return null;
}

/** The post a submission made for one channel, or null. */
export async function getPostBySubmission(
	workspaceId: string,
	submissionId: string,
	channelId: string,
): Promise<PostRecord | null> {
	const result = await getDb().query(
		`SELECT ${POST_COLUMNS} FROM post WHERE workspace_id = $1 AND submission_id = $2 AND channel_id = $3`,
		[workspaceId, submissionId, channelId],
	);
	return result.rows[0] ? toPostRecord(result.rows[0]) : null;
}

/** Undo of a post whose job did not start: deletes the `scheduled` row of this version. */
export async function deleteScheduledPost(input: {
	workspaceId: string;
	postId: string;
	version: number;
}): Promise<void> {
	await getDb().query(
		"DELETE FROM post WHERE id = $1 AND workspace_id = $2 AND version = $3 AND status = 'scheduled'",
		[input.postId, input.workspaceId, input.version],
	);
}

/** `publishing` to `failed` with the kind and sentence. Throws `PostChangedError` when the post is not `publishing` at this version. */
export async function markFailed(input: {
	workspaceId: string;
	postId: string;
	version: number;
	errorKind: PostErrorKind;
	errorMessage: string;
}): Promise<PostRecord> {
	const result = await getDb().query(
		`UPDATE post
		SET status = 'failed', error_kind = $4, error_message = $5, updated_at = now()
		WHERE id = $1 AND workspace_id = $2 AND status = 'publishing' AND version = $3
		RETURNING ${POST_COLUMNS}`,
		[
			input.postId,
			input.workspaceId,
			input.version,
			input.errorKind,
			input.errorMessage,
		],
	);
	if (!result.rows[0]) throw new PostChangedError();
	return toPostRecord(result.rows[0]);
}
