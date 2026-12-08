import { env } from "cloudflare:workers";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { buildChannelsPage } from "../channels-page";
import { ALL_PROFILES } from "../lib/search-schema";
import { sessionMiddleware } from "../session-fn";

export type {
	BufferUsage,
	ChannelCardData,
	ChannelsPageData,
	ConnectableProvider,
} from "../channels-page";

const ListChannelsInput = z.object({
	profile: z.union([z.literal(ALL_PROFILES), z.uuid()]).optional(),
});

/** The Channels page data for the session workspace. Takes no workspace id. */
export const listChannelsPage = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => ListChannelsInput.parse(data ?? {}))
	.handler(({ context, data }) =>
		buildChannelsPage({
			env,
			workspaceId: context.session.workspaceId,
			profile: data.profile,
		}),
	);
