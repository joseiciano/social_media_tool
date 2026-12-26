import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { handleFakeUse } from "../dev-fake-platform";
import { requireSession } from "../session";

export const Route = createFileRoute("/__dev/fake-platform/use")({
	server: {
		handlers: {
			POST: ({ request }) => handleFakeUse({ env, request, requireSession }),
		},
	},
});
