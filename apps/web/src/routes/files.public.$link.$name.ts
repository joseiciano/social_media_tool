import { env } from "cloudflare:workers";
import { servePublicLink } from "@app/media";
import { createFileRoute } from "@tanstack/react-router";
import { currentRequestId } from "../request-log";

export const Route = createFileRoute("/files/public/$link/$name")({
	server: {
		handlers: {
			GET: ({ request, params }) =>
				servePublicLink({
					env,
					request,
					link: params.link,
					requestId: currentRequestId(),
				}),
			HEAD: ({ request, params }) =>
				servePublicLink({
					env,
					request,
					link: params.link,
					requestId: currentRequestId(),
				}),
		},
	},
});
