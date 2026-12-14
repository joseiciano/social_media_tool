import type { PlatformId } from "@app/connections";
import type { QueuePost } from "../../server/posts";

/**
 * The line shown while a post of this platform is `publishing`. It is the sentence provider-tiktok's
 * `describePostOptions` gives in the composer. Another platform adds its own line here.
 */
export const PROCESSING_NOTICES: Partial<Record<PlatformId, string>> = {
	tiktok: "TikTok is processing this video. This can take a few minutes.",
};

export function processingNoticeOf(
	platform: PlatformId,
	status: QueuePost["status"],
): string | null {
	return status === "publishing"
		? (PROCESSING_NOTICES[platform] ?? null)
		: null;
}
