import { describe, expect, it } from "vitest";
import type { PostDetails } from "../../server/posts";
import {
	detailRows,
	detailWarning,
	externalLinkOf,
	jobStatusLabel,
	viewLabel,
} from "./details-model";
import { PROCESSING_NOTICES, processingNoticeOf } from "./processing-notice";

function details(patch: Partial<PostDetails> = {}): PostDetails {
	return {
		id: "11111111-1111-4111-8111-111111111111",
		scheduledAt: "2026-12-20T10:00:00Z",
		publishedAt: null,
		status: "scheduled",
		caption: "A caption",
		videoName: "clip.mp4",
		videoDurationSeconds: 65,
		videoDeleted: false,
		errorKind: null,
		errorMessage: null,
		attempts: 0,
		externalUrl: null,
		account: {
			id: "22222222-2222-4222-8222-222222222222",
			platform: "tiktok",
			handle: "@ada",
			publishVia: "api",
			signIn: "active",
		},
		profile: {
			id: "33333333-3333-4333-8333-333333333333",
			name: "Tech",
			color: "sky",
		},
		job: { id: "publish-x-v1", status: "sleeping" },
		...patch,
	};
}

const labels = (post: PostDetails) => detailRows(post).map((r) => r.label);
const text = (post: PostDetails, label: string) => {
	const row = detailRows(post).find((r) => r.label === label);
	return row && "text" in row ? row.text : undefined;
};

describe("detailRows", () => {
	it("lists the rows of a scheduled post in order, without Attempts at 0", () => {
		const post = details();
		expect(labels(post)).toEqual([
			"Profile",
			"Scheduled for",
			"Video",
			"Sent through",
			"Job id",
			"Job status",
		]);
		expect(text(post, "Video")).toBe("clip.mp4 (1:05)");
		expect(text(post, "Sent through")).toBe("TikTok API");
		expect(text(post, "Job id")).toBe("publish-x-v1");
		expect(text(post, "Job status")).toBe("sleeping");
	});

	it("shows Attempts above 0, Buffer, a deleted video and Published at", () => {
		const post = details({
			attempts: 2,
			videoDeleted: true,
			videoDurationSeconds: null,
			status: "published",
			publishedAt: "2026-12-20T10:01:00Z",
			account: { ...details().account, publishVia: "buffer" },
		});
		expect(labels(post)).toContain("Attempts");
		expect(text(post, "Attempts")).toBe("2");
		expect(text(post, "Video")).toBe("Deleted");
		expect(text(post, "Sent through")).toBe("Buffer");
		const time = detailRows(post).find((r) => r.key === "time");
		expect(time).toMatchObject({
			label: "Published at",
			iso: "2026-12-20T10:01:00Z",
		});
	});

	it("shows the name alone when the length is unknown", () => {
		expect(text(details({ videoDurationSeconds: null }), "Video")).toBe(
			"clip.mp4",
		);
	});
});

describe("externalLinkOf", () => {
	it("links only https addresses", () => {
		expect(externalLinkOf("https://tiktok.com/@a/video/1")).toEqual({
			href: "https://tiktok.com/@a/video/1",
		});
		expect(externalLinkOf("http://tiktok.com/x")).toEqual({
			text: "http://tiktok.com/x",
		});
		expect(externalLinkOf("javascript:alert(1)")).toEqual({
			text: "javascript:alert(1)",
		});
		expect(externalLinkOf("https://")).toEqual({ text: "https://" });
		expect(externalLinkOf(null)).toBeNull();
		expect(externalLinkOf("")).toBeNull();
	});
});

describe("job status and notices", () => {
	it("shows not_found as Not available", () => {
		expect(jobStatusLabel("not_found")).toBe("Not available");
		expect(jobStatusLabel("running")).toBe("running");
	});

	it("shows the TikTok processing line only while a TikTok post publishes", () => {
		const line =
			"TikTok is processing this video. This can take a few minutes.";
		expect(PROCESSING_NOTICES.tiktok).toBe(line);
		expect(detailWarning(details({ status: "publishing" }))).toBe(line);
		expect(processingNoticeOf("tiktok", "publishing")).toBe(line);
		expect(processingNoticeOf("tiktok", "scheduled")).toBeNull();
		expect(processingNoticeOf("bluesky", "publishing")).toBeNull();
		expect(detailWarning(details())).toBeNull();
	});

	it("shows the reason of a failed post and names the platform in the link", () => {
		expect(
			detailWarning(details({ status: "failed", errorMessage: "No." })),
		).toBe("No.");
		expect(viewLabel(details())).toBe("View on TikTok");
	});
});
