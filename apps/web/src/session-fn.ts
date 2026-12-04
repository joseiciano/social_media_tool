import { UnauthenticatedError } from "@app/auth";
import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { requireSession } from "./session";

export function unauthorizedResponse(): Response {
	return Response.json(
		{ error: { code: "UNAUTHENTICATED", message: "Not signed in" } },
		{ status: 401 },
	);
}

/** Add to every server function that touches user data: signed-out calls get 401. */
export const sessionMiddleware = createMiddleware({ type: "function" }).server(
	async ({ next }) => {
		try {
			return await next({ context: { session: await requireSession() } });
		} catch (error) {
			if (error instanceof UnauthenticatedError) throw unauthorizedResponse();
			throw error;
		}
	},
);

/** The signed-in user's session; 401 when signed out. */
export const getMySession = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.handler(({ context }) => context.session);
