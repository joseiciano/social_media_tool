/** A post is scheduled at least this long from now. */
export const MIN_LEAD_MS = 60_000;
/** A post is scheduled less than this long from now (364 days). */
export const MAX_LEAD_MS = 364 * 24 * 60 * 60 * 1000;
/** One submit makes at most this many posts. */
export const MAX_TARGETS = 20;
