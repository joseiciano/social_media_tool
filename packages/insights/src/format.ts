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

export const BUFFER_METRICS_TEXT = "Cannot view metrics while using Buffer";
export const FIRST_SYNC_TEXT = "First sync runs within 1 hour.";
export const PAUSED_TEXT = "Paused: reconnect needed";
export const NOT_ENOUGH_HISTORY_TEXT = "Not enough history yet";

/** The sentence of a row whose platform gives no metrics. */
export function unavailableText(platformName: string): string {
	return `${platformName} metrics are not available yet.`;
}

/** The line under a follower count: how it changed over the range. */
export function followersChangeText(
	change: number | null,
	rangeDays: RangeDays,
): string {
	if (change === null) return NOT_ENOUGH_HISTORY_TEXT;
	if (change === 0) return `No change in ${rangeDays} days`;
	const sign = change > 0 ? "+" : "-";
	return `${sign}${formatCount(Math.abs(change))} in ${rangeDays} days`;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * How long ago a sample was captured: "just now" under 1 minute, then "<n> min ago", "<n> hours ago"
 * and "<n> days ago". The Channels card and the By channel table both use this function.
 */
export function syncAgeText(capturedAtMs: number, nowMs: number): string {
	const age = Math.max(0, nowMs - capturedAtMs);
	if (age < MINUTE_MS) return "just now";
	if (age < HOUR_MS) return `${Math.floor(age / MINUTE_MS)} min ago`;
	if (age < DAY_MS) {
		const hours = Math.floor(age / HOUR_MS);
		return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
	}
	const days = Math.floor(age / DAY_MS);
	return `${days} ${days === 1 ? "day" : "days"} ago`;
}

/** The Channels card text: "Synced just now", "Synced 2 hours ago". */
export function syncedText(capturedAtMs: number, nowMs: number): string {
	return `Synced ${syncAgeText(capturedAtMs, nowMs)}`;
}
