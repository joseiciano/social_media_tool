import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { type DevTimersRpc, handleDevTimer } from "../dev-timers";

export const Route = createFileRoute("/__dev/timers/$name")({
	server: {
		handlers: {
			POST: ({ params }) =>
				handleDevTimer(
					env.DEV_ROUTES,
					env.JOBS as unknown as DevTimersRpc,
					params.name,
				),
		},
	},
});
