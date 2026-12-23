import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { handleDevInsightsRead } from "../dev-insights";
import { requireSession } from "../session";

export const Route = createFileRoute("/__dev/insights/read")({
	server: {
		handlers: {
			POST: ({ request }) =>
				handleDevInsightsRead({ env, request, requireSession }),
		},
	},
});
