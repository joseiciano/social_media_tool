import type { AdapterCtx } from "../../contract/types";
import { PermanentError, RetryableError } from "../../errors";

/** Thousandths of a dollar per unit: post create $0.015, post read $0.005 (per post returned), user read $0.010. */
export const X_PRICES = {
	post_create: 15,
	post_read: 5,
	user_read: 10,
} as const;

export type XPricedItem = keyof typeof X_PRICES;

/**
 * What a call costs. `guard` is the class of the limit check: `post` (the default) stops at 100% of the
 * limit and `metrics` stops at 80%, so the last 20% stays for posting. `units` is how many of `item` X bills (posts returned for a read).
 */
export type XCost = {
	item: XPricedItem;
	units?: number;
	guard?: "post" | "metrics";
};

export const DEFAULT_LIMIT_USD = 25;
const COUNTER_TTL_SECONDS = 62 * 24 * 3600;
const METRICS_STOP_PERCENT = 80;
const LOG_PERCENTS = [50, 80, 100] as const;
const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

export const CREDITS_EXHAUSTED_MESSAGE =
	"X posting is paused: this tool's X credits are used up.";

const reportedLimits = new Set<string>();

const spendKey = (month: string) => `x-spend:${month}`;
const loggedKey = (month: string, percent: number) =>
	`x-spend-logged:${month}:${percent}`;

/** The UTC month of `now` as `YYYY-MM`. */
export function monthOf(now: Date): string {
	return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

function firstOfNextMonth(now: Date): Date {
	return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/** The first day of next month in UTC as "January 1, 2027". */
export function nextMonthText(now: Date): string {
	const next = firstOfNextMonth(now);
	return `${MONTHS[next.getUTCMonth()]} 1, ${next.getUTCFullYear()}`;
}

/** Seconds from `now` to the first of next month (UTC), at least 1. */
export function secondsUntilNextMonth(now: Date): number {
	return Math.max(
		1,
		Math.ceil((firstOfNextMonth(now).getTime() - now.getTime()) / 1000),
	);
}

/**
 * The monthly limit in thousandths of a dollar from `X_MONTHLY_LIMIT_USD`. A missing or empty value is the default
 * without a log; any other value that is not a positive number is the default and logs `x_limit_invalid` once per isolate.
 */
export function limitOf(ctx: AdapterCtx): number {
	const raw: string | undefined = ctx.env.X_MONTHLY_LIMIT_USD?.trim();
	let usd = DEFAULT_LIMIT_USD;
	if (raw) {
		const parsed = Number(raw);
		if (Number.isFinite(parsed) && parsed > 0) {
			usd = parsed;
		} else if (!reportedLimits.has(raw)) {
			reportedLimits.add(raw);
			ctx.log("x_limit_invalid", { default: DEFAULT_LIMIT_USD });
		}
	}
	return Math.max(1, Math.round(usd * 1000));
}

/** The month's counter in thousandths of a dollar, or null when KV cannot be read. */
async function spentOf(ctx: AdapterCtx, month: string): Promise<number | null> {
	try {
		const stored = await ctx.env.HEARTBEAT_KV.get(spendKey(month));
		const value = Number(stored ?? 0);
		return Number.isSafeInteger(value) && value >= 0 ? value : 0;
	} catch {
		return null;
	}
}

/**
 * Runs before a priced call. At or above the limit it throws and no call is made: `PermanentError` for `post`
 * (or "Connecting" while `connecting`), `RetryableError` until next month for `metrics` from 80%.
 * A KV that cannot be read lets the call pass (X's console cap is the hard limit) and logs `x_spend_unreadable`.
 */
export async function checkSpend(
	ctx: AdapterCtx,
	cost: XCost,
	options: { connecting: boolean },
): Promise<void> {
	const now = ctx.now();
	const spent = await spentOf(ctx, monthOf(now));
	if (spent === null) {
		ctx.log("x_spend_unreadable", { month: monthOf(now) });
		return;
	}
	const limit = limitOf(ctx);
	if (cost.guard === "metrics") {
		if (spent >= Math.ceil((limit * METRICS_STOP_PERCENT) / 100)) {
			throw new RetryableError({
				message: "X metrics wait for next month's budget.",
				retryAfterSeconds: secondsUntilNextMonth(now),
			});
		}
		return;
	}
	if (spent >= limit) {
		const message = `${options.connecting ? "Connecting to X" : "X posting"} is paused until ${nextMonthText(now)}, because this tool's monthly X budget is used up.`;
		const userMessage = options.connecting
			? message
			: `${message} Use Buffer for this account, or wait.`;
		throw new PermanentError({ message: userMessage, userMessage });
	}
}

/**
 * Adds the cost of a call X answered and logs `x_spend_threshold` the first time the month's counter reaches 50%, 80%
 * and 100% of the limit. It never throws: a KV failure is logged as `x_spend_unreadable`.
 */
export async function recordSpend(ctx: AdapterCtx, cost: XCost): Promise<void> {
	const amount = X_PRICES[cost.item] * (cost.units ?? 1);
	if (!(amount > 0)) return;
	const month = monthOf(ctx.now());
	try {
		const before = await spentOf(ctx, month);
		if (before === null) {
			ctx.log("x_spend_unreadable", { month });
			return;
		}
		const after = before + amount;
		await ctx.env.HEARTBEAT_KV.put(spendKey(month), String(after), {
			expirationTtl: COUNTER_TTL_SECONDS,
		});
		const limit = limitOf(ctx);
		for (const percent of LOG_PERCENTS) {
			const at = Math.ceil((limit * percent) / 100);
			if (before < at && after >= at) {
				const key = loggedKey(month, percent);
				if ((await ctx.env.HEARTBEAT_KV.get(key)) === null) {
					await ctx.env.HEARTBEAT_KV.put(key, "1", {
						expirationTtl: COUNTER_TTL_SECONDS,
					});
					ctx.log("x_spend_threshold", { month, percent, spent: after });
				}
			}
		}
	} catch {
		ctx.log("x_spend_unreadable", { month });
	}
}
