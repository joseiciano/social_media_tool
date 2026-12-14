import { z } from "zod";

/** The days of published and cancelled posts the Queue shows before "Show older posts". */
export const QUEUE_WINDOW_DAYS = 14;
/** "Show older posts" widens the window by this many days. */
export const QUEUE_WINDOW_STEP_DAYS = 14;
/** The `since` search value never goes past this many days. */
export const QUEUE_WINDOW_MAX_DAYS = 365;

export const QUEUE_STATUS_FILTERS = [
	"all",
	"scheduled",
	"failed",
	"published",
] as const;
export type QueueStatusFilter = (typeof QUEUE_STATUS_FILTERS)[number];

/** `since` is a number of days in steps of 14, up to 365 (so 364 is the widest). */
export const QueueSince = z
	.number()
	.int()
	.min(QUEUE_WINDOW_DAYS)
	.max(QUEUE_WINDOW_MAX_DAYS)
	.refine((days) => days % QUEUE_WINDOW_STEP_DAYS === 0);
