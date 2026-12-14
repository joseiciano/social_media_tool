import {
	checkVideoOnAllPlatforms,
	cleanupWorkspaceMedia,
	countVideoUsage,
	hasVideoUsageSource,
	listVideoLinks,
	listVideos,
	type PlatformCheck,
	type VideoLinkNote,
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
	/** The temporary public link that is active for this video, if any. */
	link: { label: string; expiresAt: string } | null;
	/** How many scheduled or publishing posts use this video. Null while no module reports usage. */
	usedBy: number | null;
};

function toReadyVideo(
	env: Env,
	video: VideoRecord,
	link: VideoLinkNote | undefined,
	usedBy: number | null,
): ReadyVideo[] {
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
			link: link ? { label: link.label, expiresAt: link.expiresAt } : null,
			usedBy,
		},
	];
}

/**
 * The data for the Media page: the workspace's profiles and its `ready` videos, newest first, of one
 * profile or all. A profile id the workspace does not have is ignored and shows all videos. Videos
 * still uploading are not listed: they live in the browser that started them. Opening the page first
 * cleans up the workspace's expired links and abandoned uploads.
 */
export async function buildMediaPage(input: {
	env: Env;
	workspaceId: string;
	profile: string | undefined;
}): Promise<MediaPageData> {
	await cleanupWorkspaceMedia({
		env: input.env,
		workspaceId: input.workspaceId,
	});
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
	const links = new Map(
		(await listVideoLinks(input.workspaceId)).map((link) => [
			link.videoId,
			link,
		]),
	);
	const usage = hasVideoUsageSource()
		? await countVideoUsage(
				input.workspaceId,
				videos.map((video) => video.id),
			)
		: null;
	return {
		profiles,
		videos: videos.flatMap((video) =>
			toReadyVideo(
				input.env,
				video,
				links.get(video.id),
				usage ? (usage.get(video.id) ?? 0) : null,
			),
		),
	};
}
