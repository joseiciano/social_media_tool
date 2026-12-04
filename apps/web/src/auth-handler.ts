import { env } from "cloudflare:workers";
import { createAuth } from "@app/auth";
import { getDb } from "@app/db";

function authForRequest(request: Request) {
	if (!env.BETTER_AUTH_SECRET) {
		throw new Error("Missing secret BETTER_AUTH_SECRET");
	}
	return createAuth({
		pool: getDb(),
		secret: env.BETTER_AUTH_SECRET,
		baseURL: new URL(request.url).origin,
	});
}

/** Better Auth's HTTP handler, built for this request on the request's pool. */
export function handleAuth(request: Request): Promise<Response> {
	return authForRequest(request).handler(request);
}

export async function getSignedInEmail(
	request: Request,
): Promise<string | null> {
	const session = await authForRequest(request).api.getSession({
		headers: request.headers,
	});
	return session?.user.email ?? null;
}
