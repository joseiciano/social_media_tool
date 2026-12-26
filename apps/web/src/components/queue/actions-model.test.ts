import { describe, expect, it } from "vitest";
import type { PostDetails } from "../../server/posts";
import { timeProblem } from "../composer/composer-model";
import {
	actionsOf,
	CANCELLED_LINE,
	CONFIRM_LINE,
	movedLine,
	PUBLISHING_LINE,
	retryStateOf,
	startingWhen,
} from "./actions-model";

describe("actionsOf", () => {
	it("offers the buttons on a scheduled post and the refusal line on a publishing one", () => {
		expect(actionsOf("scheduled")).toBe("buttons");
		expect(actionsOf("publishing")).toBe("publishing");
		for (const status of ["published", "failed", "cancelled"] as const) {
			expect(actionsOf(status)).toBeNull();
		}
	});

	it("uses the sentences of the ticket", () => {
		expect(PUBLISHING_LINE).toBe(
			"This post is already publishing. It cannot be cancelled.",
		);
		expect(CONFIRM_LINE).toBe("Cancel this post? It will not be published.");
		expect(CANCELLED_LINE).toBe("Post cancelled. It will not be published.");
	});
});

describe("reschedule time", () => {
	it("starts at the post's own time in the browser's zone", () => {
		const iso = new Date(2026, 11, 20, 9, 5).toISOString();
		expect(startingWhen(iso)).toEqual({ date: "2026-12-20", time: "09:05" });
	});

	it("shares the composer's bounds: a minute to 364 days", () => {
		const now = new Date(2026, 11, 14, 12, 0);
		expect(timeProblem({ date: "2026-12-14", time: "12:00" }, now)).toBe(
			"Choose a time at least a minute from now.",
		);
		expect(timeProblem({ date: "2026-12-14", time: "12:05" }, now)).toBeNull();
		expect(timeProblem({ date: "2027-12-20", time: "12:00" }, now)).toBe(
			"Choose a time less than a year from now.",
		);
		expect(timeProblem({ date: "", time: "" }, now)).toBe(
			"Choose a date and a time.",
		);
	});

	it("names the new time in the moved line", () => {
		expect(movedLine(new Date(2026, 11, 20, 15, 30).toISOString())).toBe(
			"Post moved to Sun, Dec 20, 3:30 PM.",
		);
	});
});

function failed(patch: Partial<PostDetails> = {}): PostDetails {
	return {
		id: "11111111-1111-4111-8111-111111111111",
		scheduledAt: "2026-12-20T10:00:00Z",
		publishedAt: null,
		status: "failed",
		caption: "A caption",
		videoName: "clip.mp4",
		videoDurationSeconds: 65,
		videoDeleted: false,
		errorKind: "permanent",
		errorMessage: "It failed.",
		attempts: 1,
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
		job: { id: "publish-x-v1", status: "complete" },
		...patch,
	};
}

describe("retryStateOf", () => {
	it("offers nothing unless the post failed", () => {
		for (const status of [
			"scheduled",
			"publishing",
			"published",
			"cancelled",
		] as const) {
			expect(retryStateOf(failed({ status }))).toEqual({ kind: "none" });
		}
	});

	it("retries at once after a plain failure", () => {
		for (const errorKind of ["permanent", "check_failed"] as const) {
			expect(retryStateOf(failed({ errorKind }))).toEqual({ kind: "ready" });
		}
	});

	it("asks first for an unknown result and for a stopped post, with the sentence", () => {
		for (const errorKind of ["unknown_outcome", "stopped"] as const) {
			expect(retryStateOf(failed({ errorKind }))).toEqual({
				kind: "confirm",
				sentence:
					"We do not know if this post was published. Check TikTok before you retry.",
			});
		}
	});

	it("blocks with the reason while the sign-in needs renewing, before any confirmation", () => {
		expect(
			retryStateOf(
				failed({
					errorKind: "unknown_outcome",
					account: { ...failed().account, signIn: "reconnect_needed" },
				}),
			),
		).toEqual({
			kind: "blocked",
			reason: "Reconnect TikTok (@ada) first.",
			reconnect: true,
		});
	});

	it("blocks with the reason when the video is gone", () => {
		for (const patch of [
			{ videoDeleted: true },
			{ errorKind: "video_missing" as const },
		]) {
			expect(retryStateOf(failed(patch))).toMatchObject({
				kind: "blocked",
				reason: "The video is no longer in the library.",
				reconnect: false,
			});
		}
	});
});
