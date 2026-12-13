import { UnauthenticatedError } from "@app/auth";
import {
	getVideo,
	MediaObjectMissingError,
	serveRange,
	VideoNotFoundError,
	type VideoRecord,
	videoKey,
} from "@app/media";

type Session = { userId: string; workspaceId: string };

const CONTENT_TYPES: Record<NonNullable<VideoRecord["container"]>, string> = {
	mp4: "video/mp4",
	mov: "video/quicktime",
	webm: "video/webm",
};

function error(status: number, code: string, message: string): Response {
	return Response.json(
		{ error: { code, message } },
		{ status, headers: { "cache-control": "no-store" } },
	);
}

/**
 * `GET` or `HEAD /files/videos/<videoId>`: the session's own ready videos only, with range
 * support. A missing video, another workspace's video and an unfinished upload all answer `404`.
 */
export async function handleVideoFile(input: {
	env: Env;
	request: Request;
	videoId: string;
	requireSession: () => Promise<Session>;
}): Promise<Response> {
	let session: Session;
	try {
		session = await input.requireSession();
	} catch (cause) {
		if (cause instanceof UnauthenticatedError)
			return error(401, "UNAUTHENTICATED", "Not signed in");
		throw cause;
	}
	const notFound = () => error(404, "VIDEO_NOT_FOUND", "Video not found.");
	let video: VideoRecord;
	try {
		video = await getVideo(session.workspaceId, input.videoId);
	} catch (cause) {
		if (cause instanceof VideoNotFoundError) return notFound();
		throw cause;
	}
	if (video.status !== "ready" || video.container === null) return notFound();
	try {
		return await serveRange(input.request, {
			bucket: input.env.MEDIA,
			key: videoKey(session.workspaceId, video.id),
			contentType: CONTENT_TYPES[video.container],
			headers: { "cache-control": "private, no-store" },
		});
	} catch (cause) {
		if (cause instanceof MediaObjectMissingError) return notFound();
		throw cause;
	}
}
