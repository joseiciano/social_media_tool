import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import {
	handleDevMediaLinkCreate,
	handleDevMediaLinkRelease,
} from "../dev-media";
import { requireSession } from "../session";

export const Route = createFileRoute("/__dev/media/link")({
	server: {
		handlers: {
			POST: ({ request }) =>
				handleDevMediaLinkCreate({ env, request, requireSession }),
			DELETE: () => handleDevMediaLinkRelease({ env, requireSession }),
		},
	},
});
