import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { handleConnectCallback } from "../connect-handlers";
import { requireSession } from "../session";

export const Route = createFileRoute("/connect/$provider/callback")({
	server: {
		handlers: {
			GET: ({ request, params }) =>
				handleConnectCallback({
					env,
					request,
					provider: params.provider,
					requireSession,
				}),
		},
	},
});
