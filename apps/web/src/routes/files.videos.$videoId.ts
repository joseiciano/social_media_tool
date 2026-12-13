import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { handleVideoFile } from "../media-file-handler";
import { requireSession } from "../session";

export const Route = createFileRoute("/files/videos/$videoId")({
	server: {
		handlers: {
			GET: ({ request, params }) =>
				handleVideoFile({
					env,
					request,
					videoId: params.videoId,
					requireSession,
				}),
			HEAD: ({ request, params }) =>
				handleVideoFile({
					env,
					request,
					videoId: params.videoId,
					requireSession,
				}),
		},
	},
});
