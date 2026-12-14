import type { QueuePost } from "@app/scheduler";
import { describe, expect, it } from "vitest";
import {
	dayKey,
	formatDayHeading,
	formatTime,
	groupByDay,
	queueRefetchInterval,
	statusChanges,
	summaryLine,
	untilNextDueSoon,
	warningOf,
} from "./queue-model";

const NOW = Date.parse("2026-12-14T12:00:00Z");

function post(patch: Partial<QueuePost> & { at?: string } = {}): QueuePost {
	const { at, ...rest } = patch;
	return {
		id: crypto.randomUUID(),
		scheduledAt: at ?? "2026-12-20T10:00:00Z",
		status: "scheduled",
		caption: "A caption",
		videoName: "clip.mp4",
		errorKind: null,
		errorMessage: null,
		account: {
			id: crypto.randomUUID(),
			platform: "bluesky",
			handle: "@ada",
			publishVia: "api",
			signIn: "active",
		},
		profile: { id: crypto.randomUUID(), name: "Tech", color: "sky" },
		...rest,
	};
}

describe("day grouping", () => {
	it("puts an instant on the day of the time zone, not of UTC", () => {
		const late = "2026-12-14T23:30:00Z";
		expect(dayKey(late, "UTC")).toBe("2026-12-14");
		expect(dayKey(late, "Asia/Tokyo")).toBe("2026-12-15");
		expect(dayKey(late, "America/Los_Angeles")).toBe("2026-12-14");
	});

	it("splits posts around local midnight in a non-UTC zone and keeps their order", () => {
		const before = post({ at: "2026-12-14T14:30:00Z" });
		const after = post({ at: "2026-12-14T15:30:00Z" });
		const next = post({ at: "2026-12-15T09:00:00Z" });
		const tokyo = groupByDay([before, after, next], "Asia/Tokyo");
		expect(tokyo.map((g) => [g.key, g.posts.length])).toEqual([
			["2026-12-14", 1],
			["2026-12-15", 2],
		]);
		const utc = groupByDay([before, after, next], "UTC");
		expect(utc.map((g) => [g.key, g.posts.length])).toEqual([
			["2026-12-14", 2],
			["2026-12-15", 1],
		]);
	});

	it("returns no group for no posts", () => {
		expect(groupByDay([], "UTC")).toEqual([]);
	});

	it("names today, other days and other years", () => {
		const now = new Date(NOW);
		expect(formatDayHeading("2026-12-14", now, "UTC")).toBe(
			"Today · Mon, Dec 14",
		);
		expect(formatDayHeading("2026-12-15", now, "UTC")).toBe("Tue, Dec 15");
		expect(formatDayHeading("2025-12-15", now, "UTC")).toBe(
			"Mon, Dec 15, 2025",
		);
	});

	it("formats a time in the given zone", () => {
		const text = formatTime("2026-12-14T23:30:00Z", "Asia/Tokyo").replace(
			/\s/g,
			" ",
		);
		expect(text).toBe("8:30 AM");
	});
});

describe("queueRefetchInterval", () => {
	it("polls every 10 s while a post is publishing", () => {
		expect(queueRefetchInterval([post({ status: "publishing" })], NOW)).toBe(
			10_000,
		);
	});

	it("polls for a scheduled post due within a minute, or late", () => {
		const at = (ms: number) => new Date(NOW + ms).toISOString();
		expect(queueRefetchInterval([post({ at: at(60_000) })], NOW)).toBe(10_000);
		expect(queueRefetchInterval([post({ at: at(-5 * 60_000) })], NOW)).toBe(
			10_000,
		);
		expect(queueRefetchInterval([post({ at: at(60_001) })], NOW)).toBe(false);
	});

	it("does not poll for finished posts, an empty list or no data", () => {
		const done = ["published", "failed", "cancelled"] as const;
		expect(
			queueRefetchInterval(
				done.map((status) => post({ status, at: "2026-12-14T11:59:59Z" })),
				NOW,
			),
		).toBe(false);
		expect(queueRefetchInterval([], NOW)).toBe(false);
		expect(queueRefetchInterval(undefined, NOW)).toBe(false);
	});
});

describe("untilNextDueSoon", () => {
	it("waits until the earliest scheduled post is a minute away", () => {
		const posts = [
			post({ at: new Date(NOW + 600_000).toISOString() }),
			post({ at: new Date(NOW + 180_000).toISOString() }),
			post({ status: "failed", at: new Date(NOW + 70_000).toISOString() }),
		];
		expect(untilNextDueSoon(posts, NOW)).toBe(120_000);
		expect(untilNextDueSoon([posts[2] as QueuePost], NOW)).toBeNull();
		expect(
			untilNextDueSoon(
				[post({ at: new Date(NOW + 30_000).toISOString() })],
				NOW,
			),
		).toBeNull();
	});
});

describe("warningOf", () => {
	it("shows the reason of a failed post", () => {
		expect(
			warningOf(post({ status: "failed", errorMessage: "Bluesky said no." })),
		).toEqual({ kind: "failed", text: "Bluesky said no." });
	});

	it("warns about a scheduled post whose account needs a new sign-in", () => {
		const scheduled = post();
		scheduled.account.signIn = "reconnect_needed";
		const warning = warningOf(scheduled);
		expect(warning).toMatchObject({ kind: "reconnect" });
		expect(warning?.kind === "reconnect" && warning.lead + warning.rest).toBe(
			"Reconnect Bluesky (@ada) or this post fails.",
		);
	});

	it("shows nothing for other posts", () => {
		const published = post({ status: "published" });
		published.account.signIn = "reconnect_needed";
		expect(warningOf(published)).toBeNull();
		expect(warningOf(post())).toBeNull();
		expect(warningOf(post({ status: "failed" }))).toBeNull();
	});
});

describe("summaryLine", () => {
	it("names the profile or counts the profiles", () => {
		expect(
			summaryLine({
				scheduled: 3,
				accounts: 2,
				profileName: "Cooking",
				profileCount: 2,
			}),
		).toBe("3 scheduled across 2 accounts in Cooking");
		expect(
			summaryLine({
				scheduled: 1,
				accounts: 1,
				profileName: null,
				profileCount: 2,
			}),
		).toBe("1 scheduled across 1 account in 2 profiles");
		expect(
			summaryLine({
				scheduled: 0,
				accounts: 0,
				profileName: null,
				profileCount: 1,
			}),
		).toBe("0 scheduled across 0 accounts in 1 profile");
	});
});

describe("statusChanges", () => {
	it("says nothing when no status changed", () => {
		const a = post();
		expect(statusChanges([a], [a])).toBeNull();
		expect(statusChanges([], [a])).toBeNull();
	});

	it("names a single change and counts several", () => {
		const a = post({ status: "publishing" });
		const b = post({ status: "publishing" });
		expect(statusChanges([a], [{ ...a, status: "published" }])).toBe(
			"Bluesky @ada: post is now published.",
		);
		expect(
			statusChanges(
				[a, b],
				[
					{ ...a, status: "published" },
					{ ...b, status: "failed" },
				],
			),
		).toBe("2 posts changed status.");
	});
});
