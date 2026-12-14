import { PermanentError, type VideoSource } from "@app/connections";
import { type DbConfig, withStepDb } from "@app/db";
import { type LinkEnv, openVideoSource, VideoNotFoundError } from "@app/media";

export const VIDEO_MISSING_MESSAGE = "The video is no longer in the library.";

/** The label media-library shows for the public link: "<Platform>", or "<Platform> through Buffer". */
export function linkLabelFor(
	platformName: string,
	publishVia: "api" | "buffer",
): string {
	return publishVia === "buffer"
		? `${platformName} through Buffer`
		: platformName;
}

export type VideoProxyInput = {
	env: LinkEnv;
	db: DbConfig;
	workspaceId: string;
	videoId: string;
	/** The post's idempotency key: `releasePublicLinks` deletes the links of this owner. */
	linkOwner: string;
	linkLabel: string;
};

/**
 * Open the source in its own short DB scope. A video that is gone, not ready or in another
 * workspace is a `PermanentError`, so a call inside an adapter step ends the post for good.
 */
function open(input: VideoProxyInput): Promise<VideoSource> {
	return withStepDb(input.db, async () => {
		try {
			return await openVideoSource(input);
		} catch (error) {
			if (error instanceof VideoNotFoundError) {
				throw new PermanentError({
					message: "The video row is missing.",
					userMessage: VIDEO_MISSING_MESSAGE,
				});
			}
			throw error;
		}
	});
}

/**
 * The `VideoSource` the adapter gets. The metadata is read once; `read` and `publicUrl` open the
 * source again for each call and delegate, so no source and no database scope lives between
 * adapter steps (media-library never lets a source be kept).
 */
export async function createVideoProxy(
	input: VideoProxyInput,
): Promise<VideoSource> {
	const first = await open(input);
	return {
		sizeBytes: first.sizeBytes,
		contentType: first.contentType,
		durationSeconds: first.durationSeconds,
		width: first.width,
		height: first.height,
		read: async (range) => (await open(input)).read(range),
		publicUrl: async () => {
			const source = await open(input);
			return withStepDb(input.db, () => source.publicUrl());
		},
	};
}
