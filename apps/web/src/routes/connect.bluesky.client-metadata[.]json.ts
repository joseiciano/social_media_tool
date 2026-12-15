import { env } from "cloudflare:workers";
import { handleClientMetadata } from "@app/connections";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/connect/bluesky/client-metadata.json")({
	server: {
		handlers: {
			GET: () => handleClientMetadata(env),
		},
	},
});
