import { z } from "zod";
import { VideoNotFoundError } from "../store/errors";
import { getVideo, type MediaEnv, videoKey } from "../store/video-store";
import { VideoGoneError } from "./errors";
import { resolveRange, type VideoBytes } from "./video-source";

const CONTENT_TYPES = {
	mp4: "video/mp4",
	mov: "video/quicktime",
	webm: "video/webm",
} as const;

const ReadyVideo = z.object({
	container: z.enum(["mp4", "mov", "webm"]),
	durationSeconds: z.number(),
	width: z.number(),
	height: z.number(),
});

/**
 * Open a ready video of the workspace. Reads one database row and makes no storage call until
 * `read`. Throws `VideoNotFoundError` for an unknown video, another workspace's video or one
 * still uploading.
 */
export async function openVideoBytes(input: {
	env: MediaEnv;
	workspaceId: string;
	videoId: string;
}): Promise<VideoBytes> {
	const video = await getVideo(input.workspaceId, input.videoId);
	if (video.status !== "ready") throw new VideoNotFoundError();
	const meta = ReadyVideo.parse(video);
	const key = videoKey(input.workspaceId, video.id);
	const sizeBytes = video.sizeBytes;
	return {
		sizeBytes,
		contentType: CONTENT_TYPES[meta.container],
		durationSeconds: meta.durationSeconds,
		width: meta.width,
		height: meta.height,
		async read(range) {
			const wanted = range ? resolveRange(sizeBytes, range) : undefined;
			const object = await input.env.MEDIA.get(
				key,
				wanted ? { range: wanted } : undefined,
			);
			if (!object) throw new VideoGoneError();
			return object.body;
		},
	};
}
