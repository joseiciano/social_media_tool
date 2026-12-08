import { env } from "cloudflare:workers";
import {
	JobAlreadyExistsError,
	JobInvalidIdError,
	noopJob,
	startJob,
} from "@app/jobs";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

const CreateBody = z.object({
	id: z.string().optional(),
	runInSeconds: z.number().int().min(0).max(3600).default(0),
});

export const Route = createFileRoute("/__dev/workflows")({
	server: {
		handlers: {
			POST: async ({ request }) => {
				if (env.DEV_ROUTES !== "1") return new Response(null, { status: 404 });
				const text = await request.text();
				let body: unknown = {};
				if (text) {
					try {
						body = JSON.parse(text);
					} catch {
						return Response.json({ error: "invalid_body" }, { status: 400 });
					}
				}
				const parsed = CreateBody.safeParse(body);
				if (!parsed.success) {
					return Response.json({ error: "invalid_body" }, { status: 400 });
				}
				const { id = crypto.randomUUID(), runInSeconds } = parsed.data;
				const runAt =
					runInSeconds > 0
						? new Date(Date.now() + runInSeconds * 1000)
						: undefined;
				try {
					await startJob(noopJob.type, {}, { id, runAt });
				} catch (error) {
					if (error instanceof JobAlreadyExistsError) {
						return Response.json({ error: error.code }, { status: 409 });
					}
					if (error instanceof JobInvalidIdError) {
						return Response.json({ error: error.code }, { status: 400 });
					}
					throw error;
				}
				return Response.json({ id, runAt: runAt?.toISOString() ?? null });
			},
		},
	},
});
