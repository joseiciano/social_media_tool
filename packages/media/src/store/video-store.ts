import { getDb } from "@app/db";
import { z } from "zod";
import type { VideoContainer } from "../probe/types";
import { VideoNotFoundError } from "./errors";

export type MediaEnv = { MEDIA: R2Bucket };

export type VideoRecord = {
	id: string;
	profileId: string;
	name: string;
	status: "uploading" | "ready";
	sizeBytes: number;
	container: VideoContainer | null;
	durationSeconds: number | null;
	width: number | null;
	height: number | null;
	videoCodec: string | null;
	audioCodec: string | null;
	frameRate: number | null;
	createdAt: string;
};

export const VIDEO_COLUMNS = `id, profile_id, name, status, size_bytes::double precision AS size_bytes,
	container, duration_seconds, width, height, video_codec, audio_codec, frame_rate, created_at`;

const VideoRow = z.object({
	id: z.uuid(),
	profile_id: z.uuid(),
	name: z.string(),
	status: z.enum(["uploading", "ready"]),
	size_bytes: z.number(),
	container: z.enum(["mp4", "mov", "webm"]).nullable(),
	duration_seconds: z.number().nullable(),
	width: z.number().nullable(),
	height: z.number().nullable(),
	video_codec: z.string().nullable(),
	audio_codec: z.string().nullable(),
	frame_rate: z.number().nullable(),
	created_at: z.date(),
});

export function toVideoRecord(row: unknown): VideoRecord {
	const r = VideoRow.parse(row);
	return {
		id: r.id,
		profileId: r.profile_id,
		name: r.name,
		status: r.status,
		sizeBytes: r.size_bytes,
		container: r.container,
		durationSeconds: r.duration_seconds,
		width: r.width,
		height: r.height,
		videoCodec: r.video_codec,
		audioCodec: r.audio_codec,
		frameRate: r.frame_rate,
		createdAt: r.created_at.toISOString(),
	};
}

export function videoKey(workspaceId: string, videoId: string): string {
	return `${workspaceId}/videos/${videoId}`;
}

/** The video of the workspace, or VideoNotFoundError (another workspace's id looks the same). */
export async function getVideo(
	workspaceId: string,
	videoId: string,
): Promise<VideoRecord> {
	const id = z.uuid().safeParse(videoId);
	if (!id.success) throw new VideoNotFoundError();
	const result = await getDb().query(
		`SELECT ${VIDEO_COLUMNS} FROM video WHERE id = $1 AND workspace_id = $2`,
		[id.data, workspaceId],
	);
	if (result.rows.length === 0) throw new VideoNotFoundError();
	return toVideoRecord(result.rows[0]);
}

/** The workspace's videos, newest first, optionally of one profile. */
export async function listVideos(
	workspaceId: string,
	options: { profileId?: string } = {},
): Promise<VideoRecord[]> {
	const result = options.profileId
		? await getDb().query(
				`SELECT ${VIDEO_COLUMNS} FROM video
				WHERE workspace_id = $1 AND profile_id = $2
				ORDER BY created_at DESC, id`,
				[workspaceId, options.profileId],
			)
		: await getDb().query(
				`SELECT ${VIDEO_COLUMNS} FROM video
				WHERE workspace_id = $1
				ORDER BY created_at DESC, id`,
				[workspaceId],
			);
	return result.rows.map(toVideoRecord);
}

export type UploadRow = {
	id: string;
	status: "uploading" | "ready";
	r2Key: string;
	uploadId: string | null;
	sizeBytes: number;
	deleting: boolean;
};

const UploadRowSchema = z.object({
	id: z.uuid(),
	status: z.enum(["uploading", "ready"]),
	r2_key: z.string(),
	upload_id: z.string().nullable(),
	size_bytes: z.number(),
	deleting: z.boolean(),
});

/** The upload bookkeeping of a video in the workspace, with whether the workspace is being deleted. */
export async function getUploadRow(
	workspaceId: string,
	videoId: string,
): Promise<UploadRow> {
	const id = z.uuid().safeParse(videoId);
	if (!id.success) throw new VideoNotFoundError();
	const result = await getDb().query(
		`SELECT v.id, v.status, v.r2_key, v.upload_id, v.size_bytes::double precision AS size_bytes,
			(w.deletion_requested_at IS NOT NULL) AS deleting
		FROM video v JOIN workspace w ON w.id = v.workspace_id
		WHERE v.id = $1 AND v.workspace_id = $2`,
		[id.data, workspaceId],
	);
	if (result.rows.length === 0) throw new VideoNotFoundError();
	const row = UploadRowSchema.parse(result.rows[0]);
	return {
		id: row.id,
		status: row.status,
		r2Key: row.r2_key,
		uploadId: row.upload_id,
		sizeBytes: row.size_bytes,
		deleting: row.deleting,
	};
}
