import type { Pool } from "@neondatabase/serverless";
import type { BetterAuthOptions } from "better-auth";
import { PostgresDialect } from "kysely";

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

type PostgresPool = ConstructorParameters<typeof PostgresDialect>[0]["pool"];

export type AuthConfig = {
	/** The request's pool, from getDb(). */
	pool: Pool;
	secret: string;
	/** Public origin of the app. When unset, Better Auth uses the request origin. */
	baseURL?: string;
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
		rateLimit: { enabled: false },
	} satisfies BetterAuthOptions;
}
