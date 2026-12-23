import { describe, expect, it } from "vitest";
import {
	followerIntervalHours,
	nextFollowerDueAt,
	nextHh07,
	sampleKeysOf,
} from "./sync-plan";

const at = (iso: string) => new Date(iso);

describe("sync plan", () => {
	it("reads X at 24h, 7d and 30d and weekly; every other platform at four ages and daily", () => {
		expect(sampleKeysOf("x")).toEqual(["24h", "7d", "30d"]);
		expect(followerIntervalHours("x")).toBe(168);
		for (const platform of [
			"bluesky",
			"tiktok",
			"youtube",
			"linkedin",
			"fake",
		] as const) {
			expect(sampleKeysOf(platform)).toEqual(["1h", "24h", "7d", "30d"]);
			expect(followerIntervalHours(platform)).toBe(24);
		}
	});

	it("rounds up to the next hh:07 and keeps a time already on it", () => {
		expect(nextHh07(at("2026-12-23T10:00:00Z")).toISOString()).toBe(
			"2026-12-23T10:07:00.000Z",
		);
		expect(nextHh07(at("2026-12-23T10:07:00.000Z")).toISOString()).toBe(
			"2026-12-23T10:07:00.000Z",
		);
		expect(nextHh07(at("2026-12-23T10:07:00.001Z")).toISOString()).toBe(
			"2026-12-23T11:07:00.000Z",
		);
		expect(nextHh07(at("2026-12-23T23:59:59Z")).toISOString()).toBe(
			"2026-12-24T00:07:00.000Z",
		);
	});

	it("adds the interval to the old due time, or rounds now up when that is not after now", () => {
		const old = at("2026-12-22T10:07:00Z");
		expect(
			nextFollowerDueAt("fake", old, at("2026-12-23T09:00:00Z")).toISOString(),
		).toBe("2026-12-23T10:07:00.000Z");
		expect(
			nextFollowerDueAt("x", old, at("2026-12-23T09:00:00Z")).toISOString(),
		).toBe("2026-12-29T10:07:00.000Z");
		expect(
			nextFollowerDueAt("fake", old, at("2026-12-23T10:07:00Z")).toISOString(),
		).toBe("2026-12-23T10:07:00.000Z");
	});
});
