import type { PlatformId } from "@app/connections";

export const SAMPLE_KEYS = ["1h", "24h", "7d", "30d"] as const;
export type SampleKey = (typeof SAMPLE_KEYS)[number];

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A reading more than this long (in milliseconds) past its due time is not planned. */
export const LATE_GRACE_MS = DAY_MS;
/** A vendor wait longer than this skips the reading instead of sleeping. */
export const SKIP_WAIT_SECONDS = 86_400;
/** A pending row older than this many days past `greatest(due_at, attempt_started_at)` is dead. */
export const DEAD_AFTER_DAYS = 7;
/** A blocked row more than this many days past its original due time is skipped as `too_late`. */
export const BLOCKED_TOO_LATE_DAYS = 7;

/** Age of a post at each sample key, in milliseconds. */
export const SAMPLE_AGE_MS: Record<SampleKey, number> = {
	"1h": HOUR_MS,
	"24h": DAY_MS,
	"7d": 7 * DAY_MS,
	"30d": 30 * DAY_MS,
};

type PlatformPlan = {
	sampleKeys: readonly SampleKey[];
	followerIntervalHours: number;
};

const DEFAULT_PLAN: PlatformPlan = {
	sampleKeys: SAMPLE_KEYS,
	followerIntervalHours: 24,
};

/** X is paid per read: no 1-hour reading and a weekly follower reading. */
const X_PLAN: PlatformPlan = {
	sampleKeys: ["24h", "7d", "30d"],
	followerIntervalHours: 168,
};

const PLANS: Record<PlatformId, PlatformPlan> = {
	bluesky: DEFAULT_PLAN,
	tiktok: DEFAULT_PLAN,
	youtube: DEFAULT_PLAN,
	linkedin: DEFAULT_PLAN,
	fake: DEFAULT_PLAN,
	x: X_PLAN,
};

export function sampleKeysOf(platform: PlatformId): readonly SampleKey[] {
	return PLANS[platform].sampleKeys;
}

export function followerIntervalHours(platform: PlatformId): number {
	return PLANS[platform].followerIntervalHours;
}

/** The first `hh:07:00.000` that is not before `date`. Readings run in the hour slot the sweep wakes. */
export function nextHh07(date: Date): Date {
	const slot = Math.floor(date.getTime() / HOUR_MS) * HOUR_MS + 7 * 60_000;
	return new Date(slot >= date.getTime() ? slot : slot + HOUR_MS);
}

/** The plan row's next `due_at`: the old one plus the interval, or the next `hh:07` when that is not after `now`. */
export function nextFollowerDueAt(
	platform: PlatformId,
	oldDueAt: Date,
	now: Date,
): Date {
	const next = new Date(
		oldDueAt.getTime() + followerIntervalHours(platform) * HOUR_MS,
	);
	return next.getTime() > now.getTime() ? next : nextHh07(now);
}
