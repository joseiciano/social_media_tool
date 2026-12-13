import { getDb } from "@app/db";
import { z } from "zod";
import { serveRange } from "../http/range";
import { MediaObjectMissingError } from "../probe/byte-reader";
import { videoKey } from "../store/video-store";
import { type LinkRefusalReason, logLinkEvent } from "./link-log";
import { verifyMac } from "./link-mac";
import type { LinkEnv } from "./public-link";

const CONTENT_TYPES = {
	mp4: "video/mp4",
	mov: "video/quicktime",
	webm: "video/webm",
} as const;

const LINK_SEGMENT = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/;

const Row = z.object({
	id: z.uuid(),
	workspace_id: z.uuid(),
	video_id: z.uuid(),
	container: z.enum(["mp4", "mov", "webm"]),
	live: z.boolean(),
});

function notFound(): Response {
	return Response.json(
		{ error: { code: "NOT_FOUND", message: "Not found." } },
		{ status: 404, headers: { "cache-control": "no-store" } },
	);
}

function refuse(
	reason: LinkRefusalReason,
	fields: { workspaceId?: string; videoId?: string; linkId?: string } = {},
	requestId?: string | undefined,
): Response {
	logLinkEvent("video_link_refused", { reason, requestId, ...fields });
	return notFound();
}

/**
 * Answer `GET` or `HEAD /files/public/<id>.<mac>/<name>`. No session: the `mac` and a live link
 * row are the proof. Every refusal is the same `404`. The file name segment selects nothing.
 */
export async function servePublicLink(input: {
	env: LinkEnv;
	request: Request;
	link: string;
	requestId?: string | undefined;
	now?: Date;
}): Promise<Response> {
	const match = LINK_SEGMENT.exec(input.link);
	if (!match) return refuse("bad_mac", {}, input.requestId);
	const [, linkId = "", mac = ""] = match;
	if (!(await verifyMac(input.env.MEDIA_LINK_KEY, linkId, mac))) {
		return refuse("bad_mac", {}, input.requestId);
	}
	const now = input.now ?? new Date();
	const result = await getDb().query(
		`SELECT l.id, l.workspace_id, l.video_id, v.container, (l.expires_at > $2::timestamptz) AS live
		FROM video_public_link l JOIN video v ON v.id = l.video_id AND v.workspace_id = l.workspace_id
		WHERE l.id = $1 AND v.status = 'ready'`,
		[linkId, now.toISOString()],
	);
	const first = result.rows[0];
	if (!first) return refuse("not_found", { linkId }, input.requestId);
	const row = Row.parse(first);
	const ids = {
		workspaceId: row.workspace_id,
		videoId: row.video_id,
		linkId: row.id,
	};
	if (!row.live) return refuse("expired", ids, input.requestId);
	try {
		return await serveRange(input.request, {
			bucket: input.env.MEDIA,
			key: videoKey(row.workspace_id, row.video_id),
			contentType: CONTENT_TYPES[row.container],
			headers: { "cache-control": "no-store" },
		});
	} catch (cause) {
		if (cause instanceof MediaObjectMissingError) {
			return refuse("not_found", ids, input.requestId);
		}
		throw cause;
	}
}
