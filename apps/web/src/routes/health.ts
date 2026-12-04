import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { handleHealth } from "../health";

export const Route = createFileRoute("/health")({
	server: {
		handlers: {
			GET: ({ request }) =>
				handleHealth(new URL(request.url), env.HEARTBEAT_KV),
		},
	},
});
