import type { Pool } from "@neondatabase/serverless";
import type { BetterAuthOptions } from "better-auth";
import { PostgresDialect } from "kysely";
import { type AuthRateLimits, createRateLimitHook } from "./rate-limit";

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;
export const SESSION_LIFETIME_SECONDS = 60 * 60 * 24 * 30;

type PostgresPool = ConstructorParameters<typeof PostgresDialect>[0]["pool"];

export type AuthConfig = {
	/** The request's pool, from getDb(). */
	pool: Pool;
	secret: string;
	/** Public origin of the app. When unset, Better Auth uses the request origin. */
	baseURL?: string;
	/** The two Workers Rate Limiting bindings. The web Worker always passes them. */
	rateLimits?: AuthRateLimits;
};

export function createAuthOptions(config: AuthConfig) {
	return {
		appName: "Social Media Tool",
		secret: config.secret,
		baseURL: config.baseURL,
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
		},
		// Persistent cookie (Max-Age) so the session survives a browser restart.
		// cookieCache stays off: account deletion must end sessions on every device at once.
		session: {
			expiresIn: SESSION_LIFETIME_SECONDS,
			updateAge: 60 * 60 * 24,
			cookieCache: { enabled: false },
		},
		rateLimit: { enabled: false },
		hooks: {
			before: config.rateLimits
				? createRateLimitHook(config.rateLimits)
				: async () => {},
		},
	} satisfies BetterAuthOptions;
}
