// Read only by the Better Auth CLI (Node). No Worker imports this file.
import { applyNeonConfig } from "@app/db";
import { Pool } from "@neondatabase/serverless";
import { betterAuth } from "better-auth";
import { createAuthOptions } from "./src/options";

declare const process: { env: Record<string, string | undefined> };

const config = {
	connectionString:
		process.env.DATABASE_URL ??
		"postgres://postgres:postgres@postgres:5432/app?sslmode=disable",
	wsProxy: process.env.DB_WS_PROXY ?? "localhost:54321/v1",
};
applyNeonConfig(config);

export const auth = betterAuth(
	createAuthOptions({
		pool: new Pool({ connectionString: config.connectionString, max: 2 }),
		secret: "cli-only-secret-never-used-at-runtime",
		baseURL: "http://localhost:5173",
	}),
);
