import { z } from "zod";

/** The ranges the Insights page offers, in days. */
export const RANGE_DAYS = [7, 30, 90] as const;
export type RangeDays = (typeof RANGE_DAYS)[number];
export const DEFAULT_RANGE_DAYS: RangeDays = 30;

export const RangeDaysSchema = z.union([
	z.literal(7),
	z.literal(30),
	z.literal(90),
]);

export const TILE_KEYS = ["views", "likes", "comments", "posts"] as const;
export type TileKey = (typeof TILE_KEYS)[number];

export const TILE_LABELS: Record<TileKey, string> = {
	views: "Views",
	likes: "Likes",
	comments: "Comments",
	posts: "Posts published",
};

export const NO_NUMBER = "—";

/** The select options of the range control. */
export function rangeLabel(days: RangeDays): string {
	return `Last ${days} days`;
}

/** The announcement after a range change. */
export function rangeAnnouncement(days: RangeDays): string {
	return `Showing the last ${days} days.`;
}

/** A count with thousands separators. A missing number is a dash, never 0. */
export function formatCount(value: number | null): string {
	return value === null ? NO_NUMBER : value.toLocaleString("en-US");
}

/** The line under a tile: how the total changed against the previous period of the same length. */
export function changeText(
	value: number | null,
	previous: number | null,
	rangeDays: RangeDays,
): string {
	if (value === null) return "Nothing to compare yet";
	if (previous === null || previous === 0) {
		return `No posts in the previous ${rangeDays} days`;
	}
	const percent = Math.round(((value - previous) / previous) * 100);
	const sign = percent > 0 ? "+" : "";
	return `${sign}${percent}% vs previous ${rangeDays} days`;
}

/** The line under the page head. */
export function scopeLine(profileLabel: string): string {
	return `${profileLabel}. Direct channels only. Buffer channels do not share metrics.`;
}

export function emptyRangeText(profileLabel: string): string {
	return `No published posts in ${profileLabel}.`;
}

export const CAPPED_TEXT = "Showing the newest 1000 posts.";
