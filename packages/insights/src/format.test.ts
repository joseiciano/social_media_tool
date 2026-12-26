import { describe, expect, it } from "vitest";
import {
	ageGroupLabel,
	audienceTable,
	audienceTitle,
	barTitle,
	changeText,
	chartLabel,
	dayLabel,
	dayLabelWithYear,
	emptyRangeText,
	followersChangeText,
	followersLineLabel,
	followersPointTitle,
	formatCount,
	formatDuration,
	formatPercent,
	formatWatchTime,
	hasWatchFigures,
	NO_NUMBER,
	rangeAnnouncement,
	rangeLabel,
	readingNote,
	reasonText,
	sampleRowLabel,
	scopeLine,
	syncAgeText,
	unavailableText,
} from "./format";

describe("format", () => {
	it("shows a dash for a missing number and 0 for a real zero", () => {
		expect(formatCount(null)).toBe(NO_NUMBER);
		expect(formatCount(0)).toBe("0");
		expect(formatCount(12345)).toBe("12,345");
	});

	it("words the change against the previous range", () => {
		expect(changeText(112, 100, 30)).toBe("+12% vs previous 30 days");
		expect(changeText(97, 100, 7)).toBe("-3% vs previous 7 days");
		expect(changeText(100, 100, 90)).toBe("0% vs previous 90 days");
		expect(changeText(5, 0, 30)).toBe("No posts in the previous 30 days");
		expect(changeText(5, null, 30)).toBe("No posts in the previous 30 days");
		expect(changeText(null, 5, 30)).toBe("Nothing to compare yet");
		expect(changeText(null, null, 30)).toBe("Nothing to compare yet");
	});

	it("words the page texts", () => {
		expect(rangeLabel(7)).toBe("Last 7 days");
		expect(rangeAnnouncement(30)).toBe("Showing the last 30 days.");
		expect(scopeLine("Cooking")).toBe(
			"Cooking. Direct channels only. Buffer channels do not share metrics.",
		);
		expect(emptyRangeText("All profiles")).toBe(
			"No published posts in All profiles.",
		);
	});

	it("words the follower change and the special rows", () => {
		expect(followersChangeText(55, 30)).toBe("+55 in 30 days");
		expect(followersChangeText(-1200, 7)).toBe("-1,200 in 7 days");
		expect(followersChangeText(0, 90)).toBe("No change in 90 days");
		expect(followersChangeText(null, 30)).toBe("Not enough history yet");
		expect(unavailableText("LinkedIn")).toBe(
			"LinkedIn metrics are not available yet.",
		);
	});

	it("words the age of a sync", () => {
		expect(syncAgeText(1000, 1000 + 59_000)).toBe("just now");
		expect(syncAgeText(2000, 1000)).toBe("just now");
		expect(syncAgeText(0, 90_000)).toBe("1 min ago");
		expect(syncAgeText(0, 3 * 3_600_000)).toBe("3 hours ago");
		expect(syncAgeText(0, 2 * 86_400_000)).toBe("2 days ago");
	});
});

describe("chart texts", () => {
	it("names the peak day and value and points to the table", () => {
		const label = chartLabel([
			{ day: "2026-12-18", views: 40 },
			{ day: "2026-12-19", views: 1200 },
			{ day: "2026-12-20", views: null },
		]);
		expect(label).toContain("Dec 19, 2026");
		expect(label).toContain("1,200 views");
		expect(label).toContain("By post table");
	});

	it("says there are no views when no day has any", () => {
		expect(chartLabel([{ day: "2026-12-18", views: null }])).toContain(
			"No views yet",
		);
		expect(chartLabel([])).toContain("No views yet");
	});

	it("words days and bar titles", () => {
		expect(dayLabel("2026-01-05")).toBe("Jan 5");
		expect(dayLabelWithYear("2026-12-20")).toBe("Dec 20, 2026");
		expect(barTitle({ day: "2026-12-20", posts: 1, views: 1 })).toBe(
			"Dec 20: 1 view from 1 post",
		);
		expect(barTitle({ day: "2026-12-20", posts: 2, views: null })).toBe(
			"Dec 20: 2 posts, no view data yet",
		);
	});
});

describe("history texts", () => {
	it("words every reason with the platform's name", () => {
		expect(reasonText("reconnect_needed", "tiktok", "TikTok")).toBe(
			"Waiting for you to reconnect TikTok.",
		);
		expect(reasonText("buffer", "tiktok", "TikTok")).toBe(
			"Not read: this account posts through Buffer.",
		);
		expect(reasonText("long_wait", "youtube", "YouTube")).toBe(
			"Not read: YouTube asked the tool to wait too long.",
		);
		expect(reasonText("rejected", "linkedin", "LinkedIn")).toBe(
			"Not read: LinkedIn refused the request.",
		);
		expect(reasonText("unavailable", "bluesky", "Bluesky")).toBe(
			"Not read: Bluesky did not answer.",
		);
		expect(reasonText("too_late", "tiktok", "TikTok")).toBe(
			"Not read: the account was not syncing at that time.",
		);
		expect(reasonText("no_data", "tiktok", "TikTok")).toBe(
			"TikTok gave no numbers for this post yet.",
		);
	});

	it("uses the budget wording for a long wait on X", () => {
		expect(reasonText("long_wait", "x", "X")).toBe(
			"Not read: this tool's X budget for the month was used up.",
		);
	});

	it("does not fail on a reason it does not know", () => {
		expect(reasonText("new_reason", "tiktok", "TikTok")).toBe("Not read.");
		expect(reasonText(null, "tiktok", "TikTok")).toBe("Not read.");
	});

	it("gives a sentence for a row with no numbers and none for a row with numbers", () => {
		const args = ["tiktok", "TikTok", "Dec 24, 9:00 AM"] as const;
		expect(readingNote({ state: "pending", reason: null }, ...args)).toBe(
			"Due Dec 24, 9:00 AM",
		);
		expect(
			readingNote({ state: "blocked", reason: "reconnect_needed" }, ...args),
		).toBe("Waiting for you to reconnect TikTok.");
		expect(readingNote({ state: "skipped", reason: "rejected" }, ...args)).toBe(
			"Not read: TikTok refused the request.",
		);
		expect(readingNote({ state: "done", reason: "no_data" }, ...args)).toBe(
			"TikTok gave no numbers for this post yet.",
		);
		expect(readingNote({ state: "done", reason: null }, ...args)).toBeNull();
	});

	it("names the row by the age after publishing", () => {
		expect(sampleRowLabel("1h")).toBe("1 hour after publishing");
		expect(sampleRowLabel("24h")).toBe("1 day after publishing");
		expect(sampleRowLabel("7d")).toBe("7 days after publishing");
		expect(sampleRowLabel("30d")).toBe("30 days after publishing");
	});

	it("adds watch columns only when a reading has a watch figure", () => {
		const none = {
			watchMinutes: null,
			averageViewSeconds: null,
			averageViewPercent: null,
		};
		expect(hasWatchFigures([none, none])).toBe(false);
		expect(hasWatchFigures([none, { ...none, averageViewPercent: 0 }])).toBe(
			true,
		);
	});

	it("labels the followers line with its first and last value", () => {
		const label = followersLineLabel([
			{ day: "2026-12-01", followers: null },
			{ day: "2026-12-02", followers: 1200 },
			{ day: "2026-12-20", followers: 1350 },
		]);
		expect(label).toContain(
			"From 1,200 on Dec 2, 2026 to 1,350 on Dec 20, 2026",
		);
		expect(followersLineLabel([])).toContain("No follower counts yet");
		expect(followersLineLabel([{ day: "2026-12-02", followers: 1 }])).toContain(
			"1 follower on Dec 2, 2026",
		);
		expect(followersPointTitle({ day: "2026-12-20", followers: 1350 })).toBe(
			"Dec 20, 2026: 1,350 followers",
		);
	});
});

describe("youtube figures", () => {
	it("words watch time, duration and percent, with a dash for a missing figure", () => {
		expect(formatWatchTime(null)).toBe(NO_NUMBER);
		expect(formatWatchTime(0)).toBe("0 min");
		expect(formatWatchTime(45)).toBe("45 min");
		expect(formatWatchTime(125.4)).toBe("2 h 5 min");
		expect(formatDuration(null)).toBe(NO_NUMBER);
		expect(formatDuration(187)).toBe("3:07");
		expect(formatDuration(59.6)).toBe("1:00");
		expect(formatPercent(null)).toBe(NO_NUMBER);
		expect(formatPercent(42.54)).toBe("42.5%");
	});

	it("pivots the audience into age rows and gender columns, youngest first", () => {
		expect(ageGroupLabel("age65-")).toBe("65+");
		expect(ageGroupLabel("age25-34")).toBe("25-34");
		const rows = audienceTable([
			{ ageGroup: "age65-", gender: "male", percent: 4 },
			{ ageGroup: "age18-24", gender: "female", percent: 30 },
			{ ageGroup: "age18-24", gender: "user_specified", percent: 1 },
			{ ageGroup: "age18-24", gender: "other", percent: 9 },
		]);
		expect(rows.map((row) => row.label)).toEqual(["18-24", "65+"]);
		expect(rows[0]?.cells).toEqual({
			female: 30,
			male: null,
			user_specified: 1,
		});
		expect(audienceTitle("Dec 18, 2026")).toBe(
			"Audience, last 28 days (as of Dec 18, 2026)",
		);
	});
});
