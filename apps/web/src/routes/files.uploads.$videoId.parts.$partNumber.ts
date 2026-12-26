import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { handleUploadPart } from "../media-part-handler";
import { currentRequestId } from "../request-log";
import { requireSession } from "../session";

export const Route = createFileRoute(
	"/files/uploads/$videoId/parts/$partNumber",
)({
	server: {
		handlers: {
			PUT: ({ request, params }) =>
				handleUploadPart({
					env,
					request,
					videoId: params.videoId,
					partNumber: params.partNumber,
					requireSession,
					...(currentRequestId() ? { requestId: currentRequestId() } : {}),
				}),
		},
	},
});
