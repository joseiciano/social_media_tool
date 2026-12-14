import { listPosts as listPostsFor } from "@app/scheduler";
import { QUEUE_STATUS_FILTERS, QueueSince } from "@app/scheduler/queue-window";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { ALL_PROFILES } from "../lib/search-schema";
import { sessionMiddleware } from "../session-fn";

export type { ListPostsResult, QueuePost } from "@app/scheduler";

const ListPostsInput = z.object({
	profile: z.union([z.literal(ALL_PROFILES), z.uuid()]).optional(),
	status: z.enum(QUEUE_STATUS_FILTERS).optional(),
	since: QueueSince.optional(),
});

function parse(data: unknown): z.output<typeof ListPostsInput> {
	const parsed = ListPostsInput.safeParse(data ?? {});
	if (parsed.success) return parsed.data;
	throw Response.json(
		{
			error: {
				code: "INVALID_QUEUE_FILTER",
				message: "This Queue filter is not valid.",
			},
		},
		{ status: 400 },
	);
}

/**
 * The Queue of the session workspace: posts with their account and profile, the counts for the
 * tabs and whether older posts exist. Takes no workspace id: the session decides. A profile id of
 * another workspace matches no post.
 */
export const listPosts = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator(parse)
	.handler(({ context, data }) =>
		listPostsFor({
			workspaceId: context.session.workspaceId,
			profile: data.profile === ALL_PROFILES ? undefined : data.profile,
			status: data.status,
			since: data.since,
		}),
	);
