import { RangeDaysSchema } from "@app/insights/format";
import { QUEUE_STATUS_FILTERS, QueueSince } from "@app/scheduler/queue-window";
import { z } from "zod";

export const ALL_PROFILES = "all";

/**
 * The `profile` search parameter on every signed-in route: a profile id or "all".
 * Absent means "all". It has no schema default on purpose: a default would add `?profile=all` to every address.
 * Anything else is dropped; whether the id belongs to the workspace is checked on the server.
 */
export const ProfileSearch = z.object({
	profile: z
		.union([z.literal(ALL_PROFILES), z.uuid()])
		.optional()
		.catch(undefined),
	/** The composer is open. Only `true` counts; anything else is dropped. */
	compose: z.literal(true).optional().catch(undefined),
});

/** Search value for a link: "all" is the default, so the address stays clean. */
export function profileSearch(profile: string): {
	profile: string | undefined;
} {
	return { profile: profile === ALL_PROFILES ? undefined : profile };
}

/**
 * The Queue's own search: `status` (a tab), `post` (the row whose details open) and `since` (days of
 * older published and cancelled posts, in steps of 14). A value that does not parse is dropped, so an
 * unknown `status` shows All. `scheduled` is a one-time message value. Absent values keep the address clean.
 */
export const QueueSearch = z.object({
	status: z.enum(QUEUE_STATUS_FILTERS).optional().catch(undefined),
	post: z.uuid().optional().catch(undefined),
	since: QueueSince.optional().catch(undefined),
	/** How many posts the composer just made. The Queue shows "Scheduled N posts." once and clears it. */
	scheduled: z.number().int().min(1).max(20).optional().catch(undefined),
});

/**
 * The Insights page's own search: `range`, the days shown (7, 30 or 90). Absent means 30; a value
 * that does not parse is dropped. Sits beside `profile`.
 */
export const InsightsSearch = z.object({
	range: RangeDaysSchema.optional().catch(undefined),
});
