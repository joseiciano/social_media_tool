import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/__dev/workflows/$id")({
	server: {
		handlers: {
			GET: async ({ params }) => {
				if (env.DEV_ROUTES !== "1") return new Response(null, { status: 404 });
				const instance = await env.NOOP_WORKFLOW.get(params.id);
				return Response.json({
					id: instance.id,
					status: await instance.status(),
				});
			},
		},
	},
});
