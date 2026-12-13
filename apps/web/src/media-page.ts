import {
	checkVideoOnAllPlatforms,
	listVideos,
	type PlatformCheck,
	type VideoRecord,
} from "@app/media";
import { listProfiles, type Profile } from "@app/workspace";
import { ALL_PROFILES } from "./lib/search-schema";

export type MediaPageData = {
	profiles: Profile[];
	videos: ReadyVideo[];
};

export type ReadyVideo = Pick<
	VideoRecord,
	"id" | "profileId" | "name" | "sizeBytes" | "createdAt"
> & {
	durationSeconds: number;
	width: number;
	height: number;
	/** One check per registered platform, from the platform's rules as they are now. */
	checks: PlatformCheck[];
};

function toReadyVideo(env: Env, video: VideoRecord): ReadyVideo[] {
	if (
		video.status !== "ready" ||
		video.durationSeconds === null ||
		video.width === null ||
		video.height === null
	) {
		return [];
	}
	return [
		{
			id: video.id,
			profileId: video.profileId,
			name: video.name,
			sizeBytes: video.sizeBytes,
			createdAt: video.createdAt,
			durationSeconds: video.durationSeconds,
			width: video.width,
			height: video.height,
			checks: checkVideoOnAllPlatforms(env, {
				container: video.container,
				videoCodec: video.videoCodec,
				durationSeconds: video.durationSeconds,
				sizeBytes: video.sizeBytes,
				width: video.width,
				height: video.height,
			}),
		},
	];
}

/**
 * The data for the Media page: the workspace's profiles and its `ready` videos, newest first, of one
 * profile or all. A profile id the workspace does not have is ignored and shows all videos. Videos
 * still uploading are not listed: they live in the browser that started them.
 */
export async function buildMediaPage(input: {
	env: Env;
	workspaceId: string;
	profile: string | undefined;
}): Promise<MediaPageData> {
	const profiles = await listProfiles(input.workspaceId);
	const wanted =
		input.profile &&
		input.profile !== ALL_PROFILES &&
		profiles.some((profile) => profile.id === input.profile)
			? input.profile
			: undefined;
	const videos = await listVideos(
		input.workspaceId,
		wanted ? { profileId: wanted } : {},
	);
	return {
		profiles,
		videos: videos.flatMap((video) => toReadyVideo(input.env, video)),
	};
}
