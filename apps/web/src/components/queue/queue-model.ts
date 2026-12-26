import { providerDisplayName } from "@app/connections/result-codes";
import type { QueuePost } from "../../server/posts";
import { processingNoticeOf } from "./processing-notice";

export const DUE_SOON_MS = 60_000;
export const REFETCH_MS = 10_000;

const PARTS = ["year", "month", "day"] as const;

/** The text of a row's link: the caption, or a name for a post with no caption so the link is never empty. */
export function rowLinkText(
	post: Pick<QueuePost, "caption" | "videoName">,
): string {
	if (post.caption.trim() !== "") return post.caption;
	return post.videoName === ""
		? "Post with no caption"
		: `Post with no caption (${post.videoName})`;
}

/** The calendar day of an instant in a time zone, as `YYYY-MM-DD`. The browser's zone when `timeZone` is absent. */
export function dayKey(iso: string, timeZone?: string): string {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(new Date(iso));
	const [year, month, day] = PARTS.map(
		(type) => parts.find((part) => part.type === type)?.value ?? "",
	);
	return `${year}-${month}-${day}`;
}

export type DayGroup = { key: string; posts: QueuePost[] };

/** Groups posts that arrive ordered by time into days of the given time zone, keeping the order. */
export function groupByDay(posts: QueuePost[], timeZone?: string): DayGroup[] {
	const groups: DayGroup[] = [];
	for (const post of posts) {
		const key = dayKey(post.scheduledAt, timeZone);
		const last = groups.at(-1);
		if (last?.key === key) last.posts.push(post);
		else groups.push({ key, posts: [post] });
	}
	return groups;
}

/** "Today · Mon, Dec 14", "Tue, Dec 15" or, in another year, "Tue, Dec 15, 2026". */
export function formatDayHeading(
	key: string,
	now: Date,
	timeZone?: string,
): string {
	const [year = 0, month = 1, day = 1] = key.split("-").map(Number);
	const today = dayKey(now.toISOString(), timeZone);
	const sameYear = today.slice(0, 4) === key.slice(0, 4);
	const text = new Date(Date.UTC(year, month - 1, day, 12)).toLocaleDateString(
		"en-US",
		{
			timeZone: "UTC",
			weekday: "short",
			month: "short",
			day: "numeric",
			year: sameYear ? undefined : "numeric",
		},
	);
	return key === today ? `Today · ${text}` : text;
}

export function formatTime(iso: string, timeZone?: string): string {
	return new Date(iso).toLocaleTimeString("en-US", {
		timeZone,
		hour: "numeric",
		minute: "2-digit",
	});
}

/** "Mon, Dec 14, 12:00 PM" in the given time zone (the browser's when absent). */
export function formatDateTime(iso: string, timeZone?: string): string {
	return new Date(iso).toLocaleString("en-US", {
		timeZone,
		weekday: "short",
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});
}

/**
 * How often the Queue refetches: every 10 s while the server says a post is `publishing` or a
 * scheduled post is due within a minute (`active`, whatever the tab), never otherwise.
 */
export function queueRefetchInterval(
	active: boolean | undefined,
): number | false {
	return active ? REFETCH_MS : false;
}

/**
 * Milliseconds until the first scheduled post becomes due within a minute, or null when none will.
 * The interval above cannot start by itself while it is `false`, so the page sets one timer for this.
 * It reads the listed posts; a later post hidden by the tab is caught by the next load.
 */
export function untilNextDueSoon(
	posts: QueuePost[],
	now: number,
): number | null {
	let next: number | null = null;
	for (const post of posts) {
		if (post.status !== "scheduled") continue;
		const wait = new Date(post.scheduledAt).getTime() - DUE_SOON_MS - now;
		if (wait > 0 && (next === null || wait < next)) next = wait;
	}
	return next;
}

export type PostWarning =
	| { kind: "failed"; text: string }
	| { kind: "processing"; text: string }
	| { kind: "reconnect"; lead: string; rest: string };

/** The line under a row: a failed post's reason, or the reconnect warning of a scheduled post. */
export function warningOf(post: QueuePost): PostWarning | null {
	if (post.status === "failed" && post.errorMessage) {
		return { kind: "failed", text: post.errorMessage };
	}
	const processing = processingNoticeOf(post.account.platform, post.status);
	if (processing) return { kind: "processing", text: processing };
	if (
		post.status === "scheduled" &&
		post.account.signIn === "reconnect_needed"
	) {
		return {
			kind: "reconnect",
			lead: `Reconnect ${providerDisplayName(post.account.platform)} (${post.account.handle})`,
			rest: " or this post fails.",
		};
	}
	return null;
}

const count = (n: number, one: string, many: string) =>
	`${n} ${n === 1 ? one : many}`;

/** "3 scheduled across 2 accounts in Cooking" or "... in 2 profiles". */
export function summaryLine(input: {
	scheduled: number;
	accounts: number;
	profileName: string | null;
	profileCount: number;
}): string {
	const where =
		input.profileName ?? count(input.profileCount, "profile", "profiles");
	return `${input.scheduled} scheduled across ${count(input.accounts, "account", "accounts")} in ${where}`;
}

/** The text a screen reader hears when a refetch changed the status of listed posts. */
export function statusChanges(
	before: QueuePost[],
	after: QueuePost[],
): string | null {
	const was = new Map(before.map((post) => [post.id, post.status]));
	const changed = after.filter((post) => {
		const old = was.get(post.id);
		return old !== undefined && old !== post.status;
	});
	if (changed.length === 0) return null;
	const [only] = changed;
	if (changed.length === 1 && only) {
		return `${providerDisplayName(only.account.platform)} ${only.account.handle}: post is now ${STATUS_LABEL[only.status].toLowerCase()}.`;
	}
	return `${changed.length} posts changed status.`;
}

export const STATUS_LABEL: Record<QueuePost["status"], string> = {
	scheduled: "Scheduled",
	publishing: "Publishing",
	published: "Published",
	failed: "Failed",
	cancelled: "Cancelled",
};
