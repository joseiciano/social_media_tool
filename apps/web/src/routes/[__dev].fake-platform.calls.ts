import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { handleFakeCalls } from "../dev-fake-platform";

export const Route = createFileRoute("/__dev/fake-platform/calls")({
	server: {
		handlers: {
			GET: ({ request }) => handleFakeCalls(env, new URL(request.url)),
		},
	},
});
