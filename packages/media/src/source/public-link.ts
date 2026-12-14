import { getDb } from "@app/db";
import { z } from "zod";
import type { MediaEnv } from "../store/video-store";
import { VideoGoneError } from "./errors";
import { logLinkEvent } from "./link-log";
import { deriveMac } from "./link-mac";

export type LinkEnv = MediaEnv & {
	MEDIA_LINK_KEY: string;
	BETTER_AUTH_URL: string;
};

export const LINK_LIFETIME_MS = 24 * 60 * 60 * 1000;
export const MAX_LINK_OWNER_LENGTH = 200;
export const MAX_LINK_LABEL_LENGTH = 200;

const FILE_NAME_LIMIT = 100;
const MAX_EXTENSION = 10;

/** The video name made safe for a URL path: letters, digits, `.`, `_` and `-` only, 100 characters at most, extension kept. */
export function safeFileName(name: string): string {
	const dot = name.lastIndexOf(".");
	const clean = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, "-");
	const extension =
		dot > 0 && name.length - dot <= MAX_EXTENSION ? clean(name.slice(dot)) : "";
	const base = clean(extension ? name.slice(0, dot) : name);
	const cut = base.slice(0, FILE_NAME_LIMIT - extension.length);
	return `${cut || "video"}${extension}`;
}

const LinkRow = z.object({ id: z.uuid(), name: z.string() });

/**
 * The public URL of the link for (video, owner). Creates the link when missing and moves its
 * `expires_at` to 24 hours after `now`. Throws `VideoGoneError` when the workspace has no such
 * video (deleted, or another workspace's).
 */
export async function publicLinkUrl(input: {
	env: LinkEnv;
	workspaceId: string;
	videoId: string;
	linkOwner: string;
	linkLabel: string;
	requestId?: string | undefined;
	now?: Date;
}): Promise<string> {
	const now = input.now ?? new Date();
	const expiresAt = new Date(now.getTime() + LINK_LIFETIME_MS);
	const result = await getDb().query(
		`WITH v AS (
			SELECT id, name FROM video WHERE id = $1 AND workspace_id = $2 AND status = 'ready'
		), l AS (
			INSERT INTO video_public_link (workspace_id, video_id, owner_key, label, expires_at)
			SELECT $2, v.id, $3, $4, $5::timestamptz FROM v
			ON CONFLICT (video_id, owner_key) DO UPDATE SET expires_at = GREATEST(video_public_link.expires_at, EXCLUDED.expires_at)
			RETURNING id, (xmax = 0) AS created
		)
		SELECT l.id, l.created, v.name FROM l CROSS JOIN v`,
		[
			input.videoId,
			input.workspaceId,
			input.linkOwner,
			input.linkLabel,
			expiresAt.toISOString(),
		],
	);
	const first = result.rows[0];
	if (!first) throw new VideoGoneError();
	const row = LinkRow.parse(first);
	if (first.created === true) {
		logLinkEvent("video_link_created", {
			workspaceId: input.workspaceId,
			videoId: input.videoId,
			linkId: row.id,
			requestId: input.requestId,
		});
	}
	const mac = await deriveMac(input.env.MEDIA_LINK_KEY, row.id);
	const origin = new URL(input.env.BETTER_AUTH_URL).origin;
	return `${origin}/files/public/${row.id}.${mac}/${safeFileName(row.name)}`;
}
