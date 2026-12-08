import { APIError, createAuthMiddleware } from "better-auth/api";
import { z } from "zod";

export const RATE_LIMITED_MESSAGE = "Too many attempts. Try again in a minute.";

const IP_LIMITED_PATHS: ReadonlySet<string> = new Set([
	"/sign-in/email",
	"/sign-up/email",
	"/request-password-reset",
	"/reset-password",
]);
const EMAIL_LIMITED_PATH = "/sign-in/email";

export type RateLimiter = {
	limit(options: { key: string }): Promise<{ success: boolean }>;
};

export type AuthRateLimits = {
	/** `AUTH_IP_LIMIT`: 10 requests per 60 seconds per path and client IP. */
	ip: RateLimiter;
	/** `SIGNIN_EMAIL_LIMIT`: 5 requests per 60 seconds per email. */
	email: RateLimiter;
};

const EmailBody = z.object({ email: z.string().min(1).max(320) });

function tooManyAttempts(): never {
	throw APIError.from("TOO_MANY_REQUESTS", {
		code: "RATE_LIMITED",
		message: RATE_LIMITED_MESSAGE,
	});
}

/**
 * Better Auth `hooks.before` middleware. Requests without `CF-Connecting-IP`
 * (server-side `auth.api` calls and tests) skip the IP limit; the email limit
 * always applies to sign-in.
 */
export function createRateLimitHook(limits: AuthRateLimits) {
	return createAuthMiddleware(async (ctx) => {
		if (IP_LIMITED_PATHS.has(ctx.path)) {
			const ip = (ctx.request?.headers ?? ctx.headers)?.get("cf-connecting-ip");
			if (ip) {
				const { success } = await limits.ip.limit({ key: `${ctx.path}:${ip}` });
				if (!success) tooManyAttempts();
			}
		}
		if (ctx.path === EMAIL_LIMITED_PATH) {
			const body = EmailBody.safeParse(ctx.body);
			if (body.success) {
				const { success } = await limits.email.limit({
					key: body.data.email.trim().toLowerCase(),
				});
				if (!success) tooManyAttempts();
			}
		}
	});
}
