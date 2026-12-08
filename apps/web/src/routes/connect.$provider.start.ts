import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { handleConnectStart } from "../connect-handlers";
import { requireSession } from "../session";

export const Route = createFileRoute("/connect/$provider/start")({
	server: {
		handlers: {
			GET: ({ request, params }) =>
				handleConnectStart({
					env,
					request,
					provider: params.provider,
					requireSession,
				}),
		},
	},
});
