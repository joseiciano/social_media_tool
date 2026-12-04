import { env } from "cloudflare:workers";
import { cancelJob, getJobStatus, noopJob } from "@app/jobs";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/__dev/workflows/$id")({
	server: {
		handlers: {
			GET: async ({ params }) => {
				if (env.DEV_ROUTES !== "1") return new Response(null, { status: 404 });
				const result = await getJobStatus(noopJob.type, params.id);
				return Response.json({ id: params.id, ...result });
			},
			DELETE: async ({ params }) => {
				if (env.DEV_ROUTES !== "1") return new Response(null, { status: 404 });
				const result = await cancelJob(noopJob.type, params.id);
				return Response.json({ id: params.id, ...result });
			},
		},
	},
});
