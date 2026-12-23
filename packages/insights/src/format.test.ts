import { describe, expect, it } from "vitest";
import {
	changeText,
	emptyRangeText,
	followersChangeText,
	formatCount,
	NO_NUMBER,
	rangeAnnouncement,
	rangeLabel,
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
