import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { handleDevMediaKeys } from "../dev-media";
import { requireSession } from "../session";

export const Route = createFileRoute("/__dev/media/keys")({
	server: {
		handlers: {
			GET: () => handleDevMediaKeys({ env, requireSession }),
		},
	},
});
