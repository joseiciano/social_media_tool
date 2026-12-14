import { providerDisplayName } from "@app/connections/result-codes";
import type { PostDetails } from "../../server/posts";
import { formatDuration } from "../media/format";
import { processingNoticeOf } from "./processing-notice";

/** The link to the post on the platform, only when it is an `https://` address. Anything else is text. */
export function externalLinkOf(
	url: string | null,
): { href: string } | { text: string } | null {
	if (url === null || url === "") return null;
	if (!url.startsWith("https://")) return { text: url };
	try {
		return { href: new URL(url).href };
	} catch {
		return { text: url };
	}
}

/** "Not available" for an instance the platform no longer keeps (`not_found`, after 30 days). */
export function jobStatusLabel(status: PostDetails["job"]["status"]): string {
	return status === "not_found" ? "Not available" : status;
}

export type DetailRow =
	| { key: string; label: string; kind: "text"; text: string }
	| { key: string; label: string; kind: "profile" }
	| { key: string; label: string; kind: "time"; iso: string }
	| { key: string; label: string; kind: "code"; text: string };

/** The rows under the status pill, in the prototype's order. Attempts shows only above 0. */
export function detailRows(post: PostDetails): DetailRow[] {
	const platform = providerDisplayName(post.account.platform);
	const published = post.status === "published" && post.publishedAt !== null;
	const video = post.videoDeleted
		? "Deleted"
		: post.videoDurationSeconds === null
			? post.videoName
			: `${post.videoName} (${formatDuration(post.videoDurationSeconds)})`;
	const rows: DetailRow[] = [
		{ key: "profile", label: "Profile", kind: "profile" },
		{
			key: "time",
			label: published ? "Published at" : "Scheduled for",
			kind: "time",
			iso: published
				? (post.publishedAt ?? post.scheduledAt)
				: post.scheduledAt,
		},
		{ key: "video", label: "Video", kind: "text", text: video },
		{
			key: "via",
			label: "Sent through",
			kind: "text",
			text: post.account.publishVia === "buffer" ? "Buffer" : `${platform} API`,
		},
		{ key: "job", label: "Job id", kind: "code", text: post.job.id },
		{
			key: "jobStatus",
			label: "Job status",
			kind: "code",
			text: jobStatusLabel(post.job.status),
		},
	];
	if (post.attempts > 0) {
		rows.push({
			key: "attempts",
			label: "Attempts",
			kind: "text",
			text: String(post.attempts),
		});
	}
	return rows;
}

/** The line under the status pill: a failed post's reason, or the processing notice. */
export function detailWarning(post: PostDetails): string | null {
	if (post.status === "failed" && post.errorMessage) return post.errorMessage;
	return processingNoticeOf(post.account.platform, post.status);
}

export function viewLabel(post: PostDetails): string {
	return `View on ${providerDisplayName(post.account.platform)}`;
}
