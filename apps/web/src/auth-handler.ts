import { env } from "cloudflare:workers";
import { createAuth } from "@app/auth";
import { checkEnv, webEnvSchema } from "@app/config";
import { getDb } from "@app/db";

export function authForRequest(request: Request) {
	const { BETTER_AUTH_SECRET, AUTH_IP_LIMIT, SIGNIN_EMAIL_LIMIT } = checkEnv(
		"web",
		webEnvSchema,
		env,
	);
	return createAuth({
		pool: getDb(),
		secret: BETTER_AUTH_SECRET,
		baseURL: new URL(request.url).origin,
		rateLimits: { ip: AUTH_IP_LIMIT, email: SIGNIN_EMAIL_LIMIT },
	});
}

/** Better Auth's HTTP handler, built for this request on the request's pool. */
export function handleAuth(request: Request): Promise<Response> {
	return authForRequest(request).handler(request);
}
