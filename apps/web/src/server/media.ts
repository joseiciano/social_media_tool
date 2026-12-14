import { env } from "cloudflare:workers";
import {
	beginUpload as beginUploadFor,
	cancelUpload as cancelUploadFor,
	completeUpload as completeUploadFor,
	deleteVideo as deleteVideoFor,
} from "@app/media";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { ALL_PROFILES } from "../lib/search-schema";
import { withMediaErrors } from "../media-errors";
import { buildMediaPage } from "../media-page";
import { currentRequestId } from "../request-log";
import { sessionMiddleware } from "../session-fn";

const BeginInput = z.object({
	profileId: z.string(),
	fileName: z.string(),
	sizeBytes: z.number(),
});

const VideoIdInput = z.object({ videoId: z.string() });

const CompleteInput = VideoIdInput.extend({
	parts: z.array(z.object({ partNumber: z.number(), etag: z.string() })),
});

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
	const parsed = schema.safeParse(data);
	if (parsed.success) return parsed.data;
	throw Response.json(
		{
			error: {
				code: "INVALID_UPLOAD",
				message: "This upload is not valid. Choose the file again.",
			},
		},
		{ status: 400 },
	);
}

/** Start an upload into a profile of the session workspace. */
export const beginUpload = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => parse(BeginInput, data))
	.handler(({ context, data }) =>
		withMediaErrors(() =>
			beginUploadFor({
				env,
				workspaceId: context.session.workspaceId,
				requestId: currentRequestId(),
				...data,
			}),
		),
	);

/** Finish an upload: the browser sends every part number and etag. */
export const completeUpload = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => parse(CompleteInput, data))
	.handler(({ context, data }) =>
		withMediaErrors(() =>
			completeUploadFor({
				env,
				workspaceId: context.session.workspaceId,
				requestId: currentRequestId(),
				...data,
			}),
		),
	);

/** Cancel a running upload and remove its row. */
export const cancelUpload = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => parse(VideoIdInput, data))
	.handler(({ context, data }) =>
		withMediaErrors(() =>
			cancelUploadFor({
				env,
				workspaceId: context.session.workspaceId,
				requestId: currentRequestId(),
				...data,
			}),
		),
	);

/** Delete a ready video that no scheduled post uses. */
export const deleteVideo = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => parse(VideoIdInput, data))
	.handler(({ context, data }) =>
		withMediaErrors(() =>
			deleteVideoFor({
				env,
				workspaceId: context.session.workspaceId,
				requestId: currentRequestId(),
				...data,
			}),
		),
	);

const ListMediaInput = z.object({
	profile: z.union([z.literal(ALL_PROFILES), z.uuid()]).optional(),
});

/** The Media page data for the session workspace. Takes no workspace id. */
export const listMediaPage = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => ListMediaInput.parse(data ?? {}))
	.handler(({ context, data }) =>
		buildMediaPage({
			env,
			workspaceId: context.session.workspaceId,
			profile: data.profile,
		}),
	);

export type { MediaPageData, ReadyVideo } from "../media-page";
