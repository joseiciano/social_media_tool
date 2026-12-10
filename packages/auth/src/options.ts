import type { MailTransport } from "@app/mail";
import type { Pool } from "@neondatabase/serverless";
import type { BetterAuthOptions } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { PostgresDialect } from "kysely";
import { type AuthRateLimits, createRateLimitHook } from "./rate-limit";
import { createSignInBlock } from "./sign-in-block";
import { createSignUpBlockHook, type SignUpBlock } from "./sign-up-block";

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;
export const SESSION_LIFETIME_SECONDS = 60 * 60 * 24 * 30;
export const RESET_TOKEN_LIFETIME_SECONDS = 60 * 60;

type PostgresPool = ConstructorParameters<typeof PostgresDialect>[0]["pool"];

export type AuthConfig = {
	/** The request's pool, from getDb(). */
	pool: Pool;
	secret: string;
	/**
	 * The app's fixed public origin (`BETTER_AUTH_URL`). Reset links are built on it and it is
	 * the only trusted origin, so no link ever takes its host from a request.
	 */
	baseURL: string;
	/** The mail transport. Without one, password reset is off (`RESET_PASSWORD_DISABLED`). */
	mail?: MailTransport | undefined;
	/** The two Workers Rate Limiting bindings. The web Worker always passes them. */
	rateLimits?: AuthRateLimits;
	/** Countries refused at sign-up, with the 403 message. Without it no sign-up is refused. */
	signUpBlock?: SignUpBlock;
};

function createBeforeHook(config: AuthConfig) {
	const hooks = [
		config.signUpBlock ? createSignUpBlockHook(config.signUpBlock) : undefined,
		config.rateLimits ? createRateLimitHook(config.rateLimits) : undefined,
	].filter((hook) => hook !== undefined);
	return createAuthMiddleware(async (ctx) => {
		for (const hook of hooks) await hook(ctx);
	});
}

export function createAuthOptions(config: AuthConfig) {
	return {
		appName: "Social Media Tool",
		secret: config.secret,
		baseURL: config.baseURL,
		trustedOrigins: [new URL(config.baseURL).origin],
		database: {
			dialect: new PostgresDialect({
				// Neon's Pool has the pg.Pool methods Kysely calls; only its overloaded types differ.
				pool: config.pool as unknown as PostgresPool,
			}),
			type: "postgres",
			transaction: true,
		},
		emailAndPassword: {
			enabled: true,
			minPasswordLength: MIN_PASSWORD_LENGTH,
			maxPasswordLength: MAX_PASSWORD_LENGTH,
			autoSignIn: true,
			requireEmailVerification: false,
			resetPasswordTokenExpiresIn: RESET_TOKEN_LIFETIME_SECONDS,
			...(config.mail
				? { sendResetPassword: sendResetEmail(config.mail) }
				: {}),
		},
		// Persistent cookie (Max-Age) so the session survives a browser restart.
		// cookieCache stays off: account deletion must end sessions on every device at once.
		session: {
			expiresIn: SESSION_LIFETIME_SECONDS,
			updateAge: 60 * 60 * 24,
			cookieCache: { enabled: false },
		},
		databaseHooks: {
			session: { create: { before: createSignInBlock(config.pool) } },
		},
		rateLimit: { enabled: false },
		hooks: { before: createBeforeHook(config) },
	} satisfies BetterAuthOptions;
}

function sendResetEmail(mail: MailTransport) {
	return async ({ user, url }: { user: { email: string }; url: string }) => {
		await mail.send({
			to: user.email,
			subject: "Reset your password",
			body: `Open this link to choose a new password. It works once and expires in 1 hour.\n\n${url}\n\nIf you did not ask for this, ignore this email.`,
		});
	};
}
