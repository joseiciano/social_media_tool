import type { PlatformId } from "@app/connections";
import { getDb } from "@app/db";
import { getJobStatus, type JobStatus } from "@app/jobs";
import { z } from "zod";
import { PLATFORM_IDS, PROFILE_COLORS } from "./list-posts";
import {
	POST_ERROR_KINDS,
	POST_STATUSES,
	type PostErrorKind,
	type PostStatus,
} from "./post-store";
import { PUBLISH_POST_JOB_TYPE, publishPostJobId } from "./publish-job";
import { markStuckPosts } from "./stuck";

export type PostDetails = {
	id: string;
	/** ISO instant. */
	scheduledAt: string;
	/** ISO instant, set once the post is published. */
	publishedAt: string | null;
	status: PostStatus;
	caption: string;
	videoName: string;
	/** Seconds; null when the video was deleted or its length is unknown. */
	videoDurationSeconds: number | null;
	videoDeleted: boolean;
	errorKind: PostErrorKind | null;
	errorMessage: string | null;
	attempts: number;
	externalUrl: string | null;
	account: {
		id: string;
		platform: PlatformId;
		handle: string;
		publishVia: "api" | "buffer";
		signIn: "active" | "reconnect_needed";
	};
	profile: {
		id: string;
		name: string;
		color: (typeof PROFILE_COLORS)[number];
	};
	/** The publish job of this version of the post. Its error text is never returned. */
	job: { id: string; status: JobStatus };
};

const Row = z.object({
	id: z.uuid(),
	version: z.number().int(),
	scheduled_at: z.date(),
	published_at: z.date().nullable(),
	status: z.enum(POST_STATUSES),
	caption: z.string(),
	video_id: z.uuid().nullable(),
	video_name: z.string(),
	video_duration: z.number().nullable(),
	error_kind: z.enum(POST_ERROR_KINDS).nullable(),
	error_message: z.string().nullable(),
	attempts: z.number().int(),
	external_url: z.string().nullable(),
	channel_id: z.uuid(),
	platform: z.enum(PLATFORM_IDS),
	handle: z.string(),
	publish_via: z.enum(["api", "buffer"]),
	channel_status: z.enum(["active", "reconnect_needed"]),
	profile_id: z.uuid(),
	profile_name: z.string(),
	profile_color: z.enum(PROFILE_COLORS),
});

const POST_SQL = `SELECT p.id, p.version, p.scheduled_at, p.published_at, p.status, p.caption, p.video_id,
		p.video_name, v.duration_seconds AS video_duration, p.error_kind, p.error_message, p.attempts,
		p.external_url, c.id AS channel_id, c.platform, c.handle, c.publish_via,
		cr.status AS channel_status, pr.id AS profile_id, pr.name AS profile_name, pr.color AS profile_color
	FROM post p
	JOIN channel c ON c.id = p.channel_id AND c.workspace_id = p.workspace_id
	JOIN provider_credential cr ON cr.id = c.credential_id AND cr.workspace_id = p.workspace_id
	JOIN profile pr ON pr.id = c.profile_id AND pr.workspace_id = p.workspace_id
	LEFT JOIN video v ON v.id = p.video_id AND v.workspace_id = p.workspace_id
	WHERE p.id = $1 AND p.workspace_id = $2`;

async function readRow(workspaceId: string, postId: string) {
	const result = await getDb().query(POST_SQL, [postId, workspaceId]);
	return result.rows[0] === undefined ? null : Row.parse(result.rows[0]);
}

/**
 * One post of the session workspace with its account, profile, video copy and the status of its
 * publish job, or null when the post does not exist or belongs to another workspace. A `publishing`
 * post whose job ended is marked `failed` first (`markStuckPosts`). Needs a DB scope. The job's
 * error text is not returned: it can hold vendor text.
 */
export async function getPostDetails(
	workspaceId: string,
	postId: string,
): Promise<PostDetails | null> {
	const parsed = z.object({ w: z.uuid(), p: z.uuid() }).safeParse({
		w: workspaceId,
		p: postId,
	});
	if (!parsed.success) return null;
	let row = await readRow(workspaceId, postId);
	if (row?.status === "publishing") {
		const marked = await markStuckPosts(workspaceId, [postId]);
		if (marked.length > 0) row = await readRow(workspaceId, postId);
	}
	if (!row) return null;
	const jobId = publishPostJobId(row.id, row.version);
	const job = await getJobStatus(PUBLISH_POST_JOB_TYPE, jobId).catch(
		(): { status: JobStatus } => ({ status: "unknown" }),
	);
	return {
		id: row.id,
		scheduledAt: row.scheduled_at.toISOString(),
		publishedAt: row.published_at?.toISOString() ?? null,
		status: row.status,
		caption: row.caption,
		videoName: row.video_name,
		videoDurationSeconds: row.video_duration,
		videoDeleted: row.video_id === null,
		errorKind: row.error_kind,
		errorMessage: row.error_message,
		attempts: row.attempts,
		externalUrl: row.external_url,
		account: {
			id: row.channel_id,
			platform: row.platform,
			handle: row.handle,
			publishVia: row.publish_via,
			signIn: row.channel_status,
		},
		profile: {
			id: row.profile_id,
			name: row.profile_name,
			color: row.profile_color,
		},
		job: { id: jobId, status: job.status },
	};
}
