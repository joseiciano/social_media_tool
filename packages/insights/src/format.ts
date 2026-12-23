import type { PlatformId } from "@app/connections";
import { z } from "zod";
import type { SampleKey } from "./sync-plan";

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

export const VIEWS_CHART_TITLE = "Views by publish day";
export const VIEWS_CHART_CAPTION =
	"Total views so far of the posts published each day.";
export const BY_POST_TITLE = "By post";
export const FIRST_READING_TEXT = "First reading soon";
export const SHOW_MORE_TEXT = "Show more";
export const POSTS_PAGE_SIZE = 50;

const DAY_NAMES = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

/** `2026-12-20` as "Dec 20". The day is already in the browser's zone; no zone math here. */
export function dayLabel(day: string): string {
	const [, month, date] = day.split("-").map(Number);
	return `${DAY_NAMES[(month ?? 1) - 1] ?? ""} ${date}`;
}

/** `2026-12-20` as "Dec 20, 2026". */
export function dayLabelWithYear(day: string): string {
	return `${dayLabel(day)}, ${day.slice(0, 4)}`;
}

/** The text alternative of the chart: the peak day and its value, and where the details are. */
export function chartLabel(
	days: readonly { day: string; views: number | null }[],
): string {
	let peak: { day: string; views: number } | null = null;
	for (const entry of days) {
		if (
			entry.views !== null &&
			entry.views > 0 &&
			(!peak || entry.views > peak.views)
		) {
			peak = { day: entry.day, views: entry.views };
		}
	}
	const where = "The By post table has the details.";
	if (!peak) return `Bar chart of views by publish day. No views yet. ${where}`;
	return `Bar chart of views by publish day. The peak is ${dayLabelWithYear(peak.day)} with ${formatCount(peak.views)} ${peak.views === 1 ? "view" : "views"}. ${where}`;
}

/** The title of one bar. */
export function barTitle(entry: {
	day: string;
	posts: number;
	views: number | null;
}): string {
	const posts = `${entry.posts} ${entry.posts === 1 ? "post" : "posts"}`;
	if (entry.views === null)
		return `${dayLabel(entry.day)}: ${posts}, no view data yet`;
	return `${dayLabel(entry.day)}: ${formatCount(entry.views)} ${entry.views === 1 ? "view" : "views"} from ${posts}`;
}

/** The name of the link to a post. */
export function openOnText(platformName: string): string {
	return `Open on ${platformName}`;
}

export const POST_HISTORY_TITLE = "Post history";
export const ACCOUNT_HISTORY_TITLE = "Followers by day";
export const NO_READINGS_TEXT = "No readings are planned for this post.";
export const NO_FOLLOWER_DAYS_TEXT = "No follower counts have been read yet.";

/** The age of a reading, as the Post history table names its rows. */
export const SAMPLE_LABELS: Record<SampleKey, string> = {
	"1h": "1 hour",
	"24h": "1 day",
	"7d": "7 days",
	"30d": "30 days",
};

/** The row name: "1 hour after publishing". */
export function sampleRowLabel(key: SampleKey): string {
	return `${SAMPLE_LABELS[key]} after publishing`;
}

/** The text of a reading that has not been taken yet. `dueLabel` is the due time in the browser's zone. */
export function dueText(dueLabel: string): string {
	return `Due ${dueLabel}`;
}

/** Every `reason` a reading row can carry; a new one fails the build in `reasonText`. */
export type ReadingReason =
	| "reconnect_needed"
	| "buffer"
	| "long_wait"
	| "rejected"
	| "unavailable"
	| "too_late"
	| "no_data";

const READING_REASONS: readonly string[] = [
	"reconnect_needed",
	"buffer",
	"long_wait",
	"rejected",
	"unavailable",
	"too_late",
	"no_data",
] satisfies ReadingReason[];

function isReadingReason(reason: string): reason is ReadingReason {
	return READING_REASONS.includes(reason);
}

/** The sentence for a reading with no numbers. X has its own wording for a long wait: its monthly budget. */
export function reasonText(
	reason: string | null,
	platform: PlatformId,
	platformName: string,
): string {
	if (reason === null || !isReadingReason(reason)) return "Not read.";
	switch (reason) {
		case "reconnect_needed":
			return `Waiting for you to reconnect ${platformName}.`;
		case "buffer":
			return "Not read: this account posts through Buffer.";
		case "long_wait":
			return platform === "x"
				? "Not read: this tool's X budget for the month was used up."
				: `Not read: ${platformName} asked the tool to wait too long.`;
		case "rejected":
			return `Not read: ${platformName} refused the request.`;
		case "unavailable":
			return `Not read: ${platformName} did not answer.`;
		case "too_late":
			return "Not read: the account was not syncing at that time.";
		case "no_data":
			return `${platformName} gave no numbers for this post yet.`;
		default: {
			const unreachable: never = reason;
			return unreachable;
		}
	}
}

type ReadingLike = {
	state: "pending" | "blocked" | "done" | "skipped";
	reason: string | null;
};

/**
 * The one sentence of a reading row that has no numbers, or null when the row shows numbers.
 * A `pending` row says when it is due.
 */
export function readingNote(
	reading: ReadingLike,
	platform: PlatformId,
	platformName: string,
	dueLabel: string,
): string | null {
	if (reading.state === "pending") return dueText(dueLabel);
	if (reading.state === "done" && reading.reason === null) return null;
	return reasonText(reading.reason, platform, platformName);
}

/** True when any reading has a watch figure: the post dialog then adds the three watch columns. */
export function hasWatchFigures(
	readings: readonly {
		watchMinutes: number | null;
		averageViewSeconds: number | null;
		averageViewPercent: number | null;
	}[],
): boolean {
	return readings.some(
		(r) =>
			r.watchMinutes !== null ||
			r.averageViewSeconds !== null ||
			r.averageViewPercent !== null,
	);
}

/** A watch figure with at most one decimal; a missing one is a dash. */
export function formatDecimal(value: number | null): string {
	if (value === null) return NO_NUMBER;
	return value.toLocaleString("en-US", { maximumFractionDigits: 1 });
}

/** The text alternative of the followers line: the first and last value. `days` is oldest first. */
export function followersLineLabel(
	days: readonly { day: string; followers: number | null }[],
): string {
	const known = days.filter((d) => d.followers !== null);
	const first = known[0];
	const last = known[known.length - 1];
	if (!first || !last)
		return "Line chart of followers by day. No follower counts yet.";
	if (first === last) {
		return `Line chart of followers by day. ${formatCount(last.followers)} ${last.followers === 1 ? "follower" : "followers"} on ${dayLabelWithYear(last.day)}.`;
	}
	return `Line chart of followers by day. From ${formatCount(first.followers)} on ${dayLabelWithYear(first.day)} to ${formatCount(last.followers)} on ${dayLabelWithYear(last.day)}. The table has every day.`;
}

/** The title of one point of the followers line. */
export function followersPointTitle(entry: {
	day: string;
	followers: number | null;
}): string {
	return `${dayLabelWithYear(entry.day)}: ${formatCount(entry.followers)} ${entry.followers === 1 ? "follower" : "followers"}`;
}

export const YOUTUBE_TITLE = "YouTube";
export const YOUTUBE_TILE_LABELS = {
	watchTime: "Watch time",
	averageDuration: "Average view duration",
	averageViewed: "Average viewed",
} as const;
export const AUDIENCE_HIDDEN_TEXT =
	"YouTube hides audience figures below its privacy thresholds.";
export const AUDIENCE_NONE_TEXT = "No audience reading yet.";

/** Watch time as hours and minutes ("12 h 5 min", "45 min"); a missing figure is a dash. */
export function formatWatchTime(minutes: number | null): string {
	if (minutes === null) return NO_NUMBER;
	const total = Math.round(minutes);
	const hours = Math.floor(total / 60);
	const rest = total % 60;
	if (hours === 0) return `${rest} min`;
	return `${hours.toLocaleString("en-US")} h ${rest} min`;
}

/** A duration in whole seconds as m:ss ("3:07"); a missing figure is a dash. */
export function formatDuration(seconds: number | null): string {
	if (seconds === null) return NO_NUMBER;
	const total = Math.round(seconds);
	const rest = total % 60;
	return `${Math.floor(total / 60)}:${String(rest).padStart(2, "0")}`;
}

/** A percent with at most one decimal ("42.5%"); a missing figure is a dash. */
export function formatPercent(value: number | null): string {
	if (value === null) return NO_NUMBER;
	return `${formatDecimal(value)}%`;
}

export const AUDIENCE_GENDERS = ["female", "male", "user_specified"] as const;
export type AudienceGender = (typeof AUDIENCE_GENDERS)[number];
export const GENDER_LABELS: Record<AudienceGender, string> = {
	female: "Female",
	male: "Male",
	user_specified: "User specified",
};

/** "age25-34" and "25-34" read "25-34"; "age65-" reads "65+". */
export function ageGroupLabel(ageGroup: string): string {
	const bare = ageGroup.replace(/^age/i, "");
	return bare.endsWith("-") ? `${bare.slice(0, -1)}+` : bare;
}

export type AudienceRow = {
	ageGroup: string;
	label: string;
	cells: Record<AudienceGender, number | null>;
};

/**
 * Pivots audience rows into one row per age group (youngest first) and a column per gender.
 * A gender YouTube gave no row for is null; a gender outside the three columns is left out.
 */
export function audienceTable(
	audience: readonly { ageGroup: string; gender: string; percent: number }[],
): AudienceRow[] {
	const rows = new Map<string, AudienceRow>();
	for (const entry of audience) {
		const gender = AUDIENCE_GENDERS.find((g) => g === entry.gender);
		if (gender === undefined) continue;
		const row = rows.get(entry.ageGroup) ?? {
			ageGroup: entry.ageGroup,
			label: ageGroupLabel(entry.ageGroup),
			cells: { female: null, male: null, user_specified: null },
		};
		row.cells[gender] = entry.percent;
		rows.set(entry.ageGroup, row);
	}
	const start = (row: AudienceRow) => Number.parseInt(row.label, 10) || 0;
	return [...rows.values()].sort((a, b) => start(a) - start(b));
}

/** The heading of a channel's audience table. `dayText` is the sample's day, already worded. */
export function audienceTitle(dayText: string | null): string {
	return dayText === null
		? "Audience, last 28 days"
		: `Audience, last 28 days (as of ${dayText})`;
}
