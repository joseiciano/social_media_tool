import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { handleFakeFaults } from "../dev-fake-platform";

export const Route = createFileRoute("/__dev/fake-platform/faults")({
	server: {
		handlers: {
			POST: ({ request }) => handleFakeFaults(env, request),
		},
	},
});
