import type { VideoSource } from "@app/connections";
import { z } from "zod";
import { openVideoBytes } from "./open-video-bytes";
import {
	type LinkEnv,
	MAX_LINK_LABEL_LENGTH,
	MAX_LINK_OWNER_LENGTH,
	publicLinkUrl,
} from "./public-link";

const LinkInput = z.object({
	linkOwner: z.string().min(1).max(MAX_LINK_OWNER_LENGTH),
	linkLabel: z.string().min(1).max(MAX_LINK_LABEL_LENGTH),
});

/**
 * Open a ready video of the workspace as a full `VideoSource`. Reads one database row and makes
 * no storage call. `publicUrl()` creates the link for (video, owner) on its first call and
 * returns the same URL after; each call moves the link's expiry to 24 hours from now.
 */
export async function openVideoSource(input: {
	env: LinkEnv;
	workspaceId: string;
	videoId: string;
	linkOwner: string;
	linkLabel: string;
	requestId?: string | undefined;
	now?: () => Date;
}): Promise<VideoSource> {
	const link = LinkInput.parse(input);
	const bytes = await openVideoBytes(input);
	return {
		...bytes,
		publicUrl: () =>
			publicLinkUrl({
				env: input.env,
				workspaceId: input.workspaceId,
				videoId: input.videoId,
				linkOwner: link.linkOwner,
				linkLabel: link.linkLabel,
				requestId: input.requestId,
				...(input.now ? { now: input.now() } : {}),
			}),
	};
}
