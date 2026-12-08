import { describe, expect, it } from "vitest";
import { ConfigError, checkEnv, jobsEnvSchema, webEnvSchema } from "./index";

const kv = { get: () => null, put: () => null };
const r2 = { get: () => null, put: () => null, head: () => null };
const workflow = { create: () => null, get: () => null };
const service = { fetch: () => null };
const rateLimit = { limit: () => null };

const SECRET_VALUE = "s3cr3t-value-that-must-not-leak";

const webEnv = (): Record<string, unknown> => ({
	DATABASE_URL: "postgres://user:pw@host/db",
	BETTER_AUTH_SECRET: SECRET_VALUE,
	MEDIA: r2,
	HEARTBEAT_KV: kv,
	NOOP_WORKFLOW: workflow,
	JOBS: service,
	AUTH_IP_LIMIT: rateLimit,
	SIGNIN_EMAIL_LIMIT: rateLimit,
});

const jobsEnv = (): Record<string, unknown> => ({
	DATABASE_URL: "postgres://user:pw@host/db",
	MEDIA: r2,
	HEARTBEAT_KV: kv,
});

function missingOf(run: () => unknown): readonly string[] {
	try {
		run();
	} catch (error) {
		if (error instanceof ConfigError) return error.missing;
		throw error;
	}
	throw new Error("expected ConfigError");
}

describe("web env schema", () => {
	it("accepts a full env, with and without the optional keys", () => {
		expect(() => checkEnv("web", webEnvSchema, webEnv())).not.toThrow();
		const withOptional = {
			...webEnv(),
			DEV_ROUTES: "1",
			DB_WS_PROXY: "h:1/v1",
		};
		expect(() => checkEnv("web", webEnvSchema, withOptional)).not.toThrow();
	});

	it.each(Object.keys(webEnv()))("rejects a missing %s and names it", (key) => {
		const env = webEnv();
		delete env[key];
		expect(missingOf(() => checkEnv("web", webEnvSchema, env))).toEqual([key]);
	});

	it("names every missing key at once", () => {
		const missing = missingOf(() => checkEnv("web", webEnvSchema, {}));
		expect(missing).toEqual(expect.arrayContaining(Object.keys(webEnv())));
	});

	it("rejects an empty secret and a binding of the wrong shape", () => {
		const env = { ...webEnv(), BETTER_AUTH_SECRET: "", HEARTBEAT_KV: "nope" };
		expect(missingOf(() => checkEnv("web", webEnvSchema, env))).toEqual([
			"BETTER_AUTH_SECRET",
			"HEARTBEAT_KV",
		]);
	});

	it("never puts a value in the error message", () => {
		const env: Record<string, unknown> = { ...webEnv(), MEDIA: SECRET_VALUE };
		delete env.DATABASE_URL;
		try {
			checkEnv("web", webEnvSchema, env);
			expect.unreachable();
		} catch (error) {
			const message = (error as Error).message;
			expect(message).toContain("DATABASE_URL");
			expect(message).toContain("MEDIA");
			expect(message).not.toContain(SECRET_VALUE);
		}
	});
});

describe("jobs env schema", () => {
	it("accepts a full env", () => {
		expect(() => checkEnv("jobs", jobsEnvSchema, jobsEnv())).not.toThrow();
	});

	it.each(Object.keys(jobsEnv()))(
		"rejects a missing %s and names it",
		(key) => {
			const env = jobsEnv();
			delete env[key];
			expect(missingOf(() => checkEnv("jobs", jobsEnvSchema, env))).toEqual([
				key,
			]);
		},
	);
});
