import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { handleDevMail } from "../dev-mail";

export const Route = createFileRoute("/__dev/mail")({
	server: {
		handlers: {
			GET: ({ request }) =>
				handleDevMail(
					env.DEV_ROUTES,
					new URL(request.url).searchParams.get("to"),
				),
		},
	},
});
