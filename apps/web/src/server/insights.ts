import { env } from "cloudflare:workers";
import {
	GetChannelHistoryInput,
	GetInsightsInput,
	GetPostHistoryInput,
	getChannelHistory as getChannelHistoryFor,
	getInsights as getInsightsFor,
	getPostHistory as getPostHistoryFor,
	HistoryNotFoundError,
} from "@app/insights";
import { createServerFn } from "@tanstack/react-start";
import type { z } from "zod";
import { withProfileErrors } from "../profile-errors";
import { sessionMiddleware } from "../session-fn";

export type {
	ChannelHistory,
	ChannelHistoryDay,
	InsightsChannel,
	InsightsDay,
	InsightsPost,
	InsightsProfile,
	InsightsResult,
	InsightsTile,
	InsightsYoutube,
	InsightsYoutubeChannel,
	PostHistory,
	PostHistoryReading,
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

const PostHistoryRequest = GetPostHistoryInput.omit({ workspaceId: true });
const ChannelHistoryRequest = GetChannelHistoryInput.omit({
	workspaceId: true,
});

function invalidHistory(): Response {
	return Response.json(
		{
			error: {
				code: "INVALID_HISTORY_REQUEST",
				message: "This history request is not valid.",
			},
		},
		{ status: 400 },
	);
}

async function withHistoryErrors<T>(fn: () => Promise<T>): Promise<T> {
	try {
		return await fn();
	} catch (error) {
		if (error instanceof HistoryNotFoundError) {
			throw Response.json(
				{ error: { code: error.code, message: "This history was not found." } },
				{ status: 404 },
			);
		}
		throw error;
	}
}

/**
 * The readings of one published post of the session workspace. Takes no workspace id: the session
 * decides. A post of another workspace gives the same 404 as a missing one.
 */
export const getPostHistory = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = PostHistoryRequest.safeParse(data);
		if (parsed.success) return parsed.data;
		throw invalidHistory();
	})
	.handler(({ context, data }) =>
		withHistoryErrors(() =>
			getPostHistoryFor({
				postId: data.postId,
				workspaceId: context.session.workspaceId,
			}),
		),
	);

/**
 * The follower history (last 90 days) of one channel of the session workspace. A channel of
 * another workspace gives the same 404 as a missing one.
 */
export const getChannelHistory = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = ChannelHistoryRequest.safeParse(data);
		if (parsed.success) return parsed.data;
		throw invalidHistory();
	})
	.handler(({ context, data }) =>
		withHistoryErrors(() =>
			getChannelHistoryFor({
				channelId: data.channelId,
				workspaceId: context.session.workspaceId,
			}),
		),
	);
