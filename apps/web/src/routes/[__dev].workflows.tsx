import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

const CreateBody = z.object({
	sleepSeconds: z.number().int().min(0).max(3600).default(0),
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
				const instance = await env.NOOP_WORKFLOW.create({
					params: parsed.data,
				});
				return Response.json({
					id: instance.id,
					status: await instance.status(),
				});
			},
		},
	},
});
