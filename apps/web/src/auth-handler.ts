import { env } from "cloudflare:workers";
import { createAuth, SIGN_UP_BLOCKED_MESSAGE } from "@app/auth";
import { checkEnv, webEnvSchema } from "@app/config";
import { getDb } from "@app/db";
import { selectMailTransport } from "@app/mail";
import { BLOCKED_SIGN_UP_COUNTRIES } from "./legal/blocked-countries";
import { currentRequestId } from "./request-log";

export function authForRequest() {
	const {
		BETTER_AUTH_SECRET,
		BETTER_AUTH_URL,
		DEV_ROUTES,
		AUTH_IP_LIMIT,
		SIGNIN_EMAIL_LIMIT,
	} = checkEnv("web", webEnvSchema, env);
	return createAuth({
		pool: getDb(),
		secret: BETTER_AUTH_SECRET,
		baseURL: BETTER_AUTH_URL,
		mail: selectMailTransport({ DEV_ROUTES }),
		rateLimits: { ip: AUTH_IP_LIMIT, email: SIGNIN_EMAIL_LIMIT },
		signUpBlock: {
			countries: BLOCKED_SIGN_UP_COUNTRIES,
			message: SIGN_UP_BLOCKED_MESSAGE,
			onRefused: ({ country }) =>
				console.log(
					JSON.stringify({
						level: "info",
						msg: "sign_up_refused",
						country,
						requestId: currentRequestId(),
					}),
				),
		},
	});
}

/** Better Auth's HTTP handler, built for this request on the request's pool. */
export function handleAuth(request: Request): Promise<Response> {
	return authForRequest().handler(request);
}
