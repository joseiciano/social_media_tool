import { env } from "cloudflare:workers";
import { GetInsightsInput, getInsights as getInsightsFor } from "@app/insights";
import { createServerFn } from "@tanstack/react-start";
import type { z } from "zod";
import { withProfileErrors } from "../profile-errors";
import { sessionMiddleware } from "../session-fn";

export type {
	InsightsChannel,
	InsightsDay,
	InsightsPost,
	InsightsProfile,
	InsightsResult,
	InsightsTile,
} from "@app/insights";

const InsightsRequest = GetInsightsInput.omit({ workspaceId: true });

function parse(data: unknown): z.output<typeof InsightsRequest> {
	const parsed = InsightsRequest.safeParse(data);
	if (parsed.success) return parsed.data;
	throw Response.json(
		{
			error: {
				code: "INVALID_INSIGHTS_FILTER",
				message: "This Insights filter is not valid.",
			},
		},
		{ status: 400 },
	);
}

/**
 * The Insights tiles of the session workspace. Takes no workspace id: the session decides. A
 * profile id of another workspace is refused with 404.
 */
export const getInsights = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator(parse)
	.handler(({ context, data }) =>
		withProfileErrors(() =>
			getInsightsFor(
				{ ...data, workspaceId: context.session.workspaceId },
				new Date(),
				{ env },
			),
		),
	);
