import { betterAuth } from "better-auth";
import { type AuthConfig, createAuthOptions } from "./options";

/** Build a Better Auth instance for one request. Never keep it at module scope. */
export function createAuth(config: AuthConfig) {
	return betterAuth(createAuthOptions(config));
}

export type Auth = ReturnType<typeof createAuth>;
