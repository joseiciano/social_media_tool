import type { AdapterCtx } from "../../contract/types";

const ZONE = "America/Los_Angeles";
const COUNTER_TTL_SECONDS = 3 * 24 * 3600;

/** Google's daily limits: the wait ends at the next midnight Pacific time, when the quota resets. */
export const DAILY_QUOTA_REASONS = new Set([
	"quotaExceeded",
	"dailyLimitExceeded",
	"uploadLimitExceeded",
]);

export const QUOTA_WAIT_MESSAGE = "Waiting for YouTube's daily upload limit.";

const parts = new Intl.DateTimeFormat("en-US", {
	timeZone: ZONE,
	hourCycle: "h23",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
});

function wallClockOf(at: Date) {
	const read: Record<string, number> = {};
	for (const part of parts.formatToParts(at)) {
		if (part.type !== "literal") read[part.type] = Number(part.value);
	}
	return {
		year: read.year ?? 0,
		month: read.month ?? 0,
		day: read.day ?? 0,
		hour: read.hour ?? 0,
		minute: read.minute ?? 0,
		second: read.second ?? 0,
	};
}

/** The Pacific calendar date of `now`, as `YYYY-MM-DD`: the quota bucket Google counts uploads in. */
export function pacificDate(now: Date): string {
	const { year, month, day } = wallClockOf(now);
	const two = (value: number) => String(value).padStart(2, "0");
	return `${year}-${two(month)}-${two(day)}`;
}

/**
 * Seconds from `now` until the next midnight in Pacific time, at least 1. Daylight saving is handled
 * by the time zone: a change day is 23 or 25 hours long.
 */
export function secondsUntilPacificMidnight(now: Date): number {
	const today = wallClockOf(now);
	const next = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
	for (const offsetHours of [8, 7]) {
		const candidate = new Date(
			Date.UTC(
				next.getUTCFullYear(),
				next.getUTCMonth(),
				next.getUTCDate(),
				offsetHours,
			),
		);
		const wall = wallClockOf(candidate);
		if (wall.hour === 0 && wall.minute === 0 && wall.second === 0) {
			return Math.max(
				1,
				Math.ceil((candidate.getTime() - now.getTime()) / 1000),
			);
		}
	}
	return 3600;
}

const counterKey = (bucket: string) => `youtube:uploads:${bucket}`;

async function uploadsToday(
	ctx: AdapterCtx,
	bucket: string,
): Promise<number | null> {
	try {
		const stored = await ctx.env.HEARTBEAT_KV.get(counterKey(bucket));
		const count = Number(stored ?? 0);
		return Number.isSafeInteger(count) && count >= 0 ? count : 0;
	} catch {
		return null;
	}
}

/**
 * Counts one upload session of the whole Google project in a KV key per Pacific date, and logs it.
 * Advisory: the read and the write are not atomic, so two isolates at once can lose a count. A KV
 * failure never fails the upload. Never logs a token or a session URI.
 */
export async function recordUploadStarted(ctx: AdapterCtx): Promise<void> {
	const quotaBucket = pacificDate(ctx.now());
	let projectUploadsToday = await uploadsToday(ctx, quotaBucket);
	if (projectUploadsToday !== null) {
		projectUploadsToday += 1;
		try {
			await ctx.env.HEARTBEAT_KV.put(
				counterKey(quotaBucket),
				String(projectUploadsToday),
				{ expirationTtl: COUNTER_TTL_SECONDS },
			);
		} catch {
			projectUploadsToday = null;
		}
	}
	ctx.log("youtube_upload_started", { quotaBucket, projectUploadsToday });
}

/** Logs a daily quota refusal with the uploads this project made today. */
export async function recordQuotaError(ctx: AdapterCtx): Promise<void> {
	const quotaBucket = pacificDate(ctx.now());
	ctx.log("youtube_quota_error", {
		quotaBucket,
		projectUploadsToday: await uploadsToday(ctx, quotaBucket),
	});
}
