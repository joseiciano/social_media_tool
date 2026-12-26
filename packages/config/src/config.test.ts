import { describe, expect, it } from "vitest";
import {
	ConfigError,
	checkEnv,
	jobsEnvSchema,
	providerSecretGroups,
	webEnvSchema,
} from "./index";

const kv = { get: () => null, put: () => null };
const r2 = { get: () => null, put: () => null, head: () => null };
const workflow = { create: () => null, get: () => null };
const service = { fetch: () => null };
const rateLimit = { limit: () => null };

const SECRET_VALUE = "s3cr3t-value-that-must-not-leak";
const KEY = "ZGV2LW9ubHktbm90LWEtc2VjcmV0LWtleS0wMTIzNDU=";
const OTHER_KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";

const webEnv = (): Record<string, unknown> => ({
	DATABASE_URL: "postgres://user:pw@host/db",
	BETTER_AUTH_SECRET: SECRET_VALUE,
	BETTER_AUTH_URL: "https://app.example.test",
	TOKEN_ENCRYPTION_KEY: KEY,
	MEDIA_LINK_KEY: OTHER_KEY,
	LEGAL_OPERATOR_NAME: "Example Operator",
	LEGAL_CONTACT_EMAIL: "contact@example.com",
	MEDIA: r2,
	HEARTBEAT_KV: kv,
	NOOP_WORKFLOW: workflow,
	ACCOUNT_DELETION_WORKFLOW: workflow,
	CREDENTIAL_RELEASE_WORKFLOW: workflow,
	CREDENTIAL_EXPIRY_WORKFLOW: workflow,
	PUBLISH_POST_WORKFLOW: workflow,
	CHANNEL_METRICS_WORKFLOW: workflow,
	POST_METRICS_WORKFLOW: workflow,
	JOBS: service,
	AUTH_IP_LIMIT: rateLimit,
	SIGNIN_EMAIL_LIMIT: rateLimit,
});

const jobsEnv = (): Record<string, unknown> => ({
	DATABASE_URL: "postgres://user:pw@host/db",
	BETTER_AUTH_SECRET: SECRET_VALUE,
	BETTER_AUTH_URL: "https://app.example.test",
	TOKEN_ENCRYPTION_KEY: KEY,
	MEDIA_LINK_KEY: OTHER_KEY,
	ACCOUNT_DELETION_WORKFLOW: workflow,
	CREDENTIAL_RELEASE_WORKFLOW: workflow,
	CREDENTIAL_EXPIRY_WORKFLOW: workflow,
	PUBLISH_POST_WORKFLOW: workflow,
	CHANNEL_METRICS_WORKFLOW: workflow,
	POST_METRICS_WORKFLOW: workflow,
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

	it.each(["not a url", "ftp://app.example.test", ""])(
		"rejects BETTER_AUTH_URL %j and names the key only",
		(value) => {
			const env = { ...webEnv(), BETTER_AUTH_URL: value };
			expect(missingOf(() => checkEnv("web", webEnvSchema, env))).toEqual([
				"BETTER_AUTH_URL",
			]);
		},
	);

	it("reduces BETTER_AUTH_URL to its origin", () => {
		const env = {
			...webEnv(),
			BETTER_AUTH_URL: "http://localhost:5173/x/?a=1",
		};
		expect(checkEnv("web", webEnvSchema, env).BETTER_AUTH_URL).toBe(
			"http://localhost:5173",
		);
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

describe.each([
	["web", webEnvSchema, webEnv],
	["jobs", jobsEnvSchema, jobsEnv],
] as const)("%s token encryption key", (worker, schema, makeEnv) => {
	it.each([
		["missing", undefined],
		["not base64", "not base64 !!"],
		["31 bytes", btoa("a".repeat(31))],
		["33 bytes", btoa("a".repeat(33))],
		["empty", ""],
		["trailing newline", `${KEY}\n`],
	])("rejects a %s TOKEN_ENCRYPTION_KEY and names it only", (_label, value) => {
		const env = { ...makeEnv(), TOKEN_ENCRYPTION_KEY: value };
		expect(missingOf(() => checkEnv(worker, schema, env))).toEqual([
			"TOKEN_ENCRYPTION_KEY",
		]);
	});

	it("treats an empty previous key as not set", () => {
		const env = { ...makeEnv(), TOKEN_ENCRYPTION_KEY_PREVIOUS: "" };
		expect(() => checkEnv(worker, schema, env)).not.toThrow();
	});

	it("accepts a previous key and rejects a malformed one", () => {
		const ok = { ...makeEnv(), TOKEN_ENCRYPTION_KEY_PREVIOUS: OTHER_KEY };
		expect(() => checkEnv(worker, schema, ok)).not.toThrow();
		const bad = { ...makeEnv(), TOKEN_ENCRYPTION_KEY_PREVIOUS: "short" };
		expect(missingOf(() => checkEnv(worker, schema, bad))).toEqual([
			"TOKEN_ENCRYPTION_KEY_PREVIOUS",
		]);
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

describe("provider secret groups", () => {
	const groups = [
		{ provider: "sample", keys: ["SAMPLE_CLIENT_ID", "SAMPLE_CLIENT_SECRET"] },
	] as const;

	it("accepts a group that is all set and a group that is all missing", () => {
		const all = {
			...webEnv(),
			SAMPLE_CLIENT_ID: "id",
			SAMPLE_CLIENT_SECRET: "secret",
		};
		expect(() => checkEnv("web", webEnvSchema, all, groups)).not.toThrow();
		expect(() => checkEnv("web", webEnvSchema, webEnv(), groups)).not.toThrow();
	});

	it("rejects a partial group and names only the missing keys", () => {
		const env = { ...webEnv(), SAMPLE_CLIENT_ID: "id" };
		expect(missingOf(() => checkEnv("web", webEnvSchema, env, groups))).toEqual(
			["SAMPLE_CLIENT_SECRET"],
		);
	});

	it("counts an empty value as missing", () => {
		const env = {
			...webEnv(),
			SAMPLE_CLIENT_ID: "id",
			SAMPLE_CLIENT_SECRET: "",
		};
		expect(missingOf(() => checkEnv("web", webEnvSchema, env, groups))).toEqual(
			["SAMPLE_CLIENT_SECRET"],
		);
	});

	it("reports a partial group together with other missing keys", () => {
		const env: Record<string, unknown> = {
			...webEnv(),
			SAMPLE_CLIENT_SECRET: "secret",
		};
		delete env.DATABASE_URL;
		expect(missingOf(() => checkEnv("web", webEnvSchema, env, groups))).toEqual(
			["DATABASE_URL", "SAMPLE_CLIENT_ID"],
		);
	});

	it("never puts a value in the error message", () => {
		const env = { ...webEnv(), SAMPLE_CLIENT_SECRET: SECRET_VALUE };
		try {
			checkEnv("web", webEnvSchema, env, groups);
			expect.unreachable();
		} catch (error) {
			expect((error as Error).message).toContain("SAMPLE_CLIENT_ID");
			expect((error as Error).message).not.toContain(SECRET_VALUE);
		}
	});
});

describe.each([
	["web", webEnvSchema, webEnv],
	["jobs", jobsEnvSchema, jobsEnv],
] as const)("%s media link key", (worker, schema, makeEnv) => {
	it.each([
		["missing", undefined],
		["not base64", "not base64 !!"],
		["31 bytes", btoa("a".repeat(31))],
		["33 bytes", btoa("a".repeat(33))],
		["empty", ""],
	])("rejects a %s MEDIA_LINK_KEY and names it only", (_label, value) => {
		const env = { ...makeEnv(), MEDIA_LINK_KEY: value };
		const error = (() => {
			try {
				checkEnv(worker, schema, env);
			} catch (cause) {
				return cause;
			}
			return null;
		})();
		expect(error).toBeInstanceOf(ConfigError);
		expect(String(error)).toContain("MEDIA_LINK_KEY");
		expect(String(error)).not.toContain(String(value || "\u0000"));
	});
});

describe("Bluesky client key", () => {
	const JWK = JSON.stringify({
		kty: "EC",
		crv: "P-256",
		x: "Q-azCPnCXk6zp2aTIuKBdwMrUwx_-TuPaTYb2oyFiUw",
		y: "sclTbWTjhBnBd9YcCJIlMJF1BSZAvwTYYKeX9NJKruc",
		d: "T6GntbwuS9fjLqhIRVJKdkm01ouZi1sMxEFm8rDbMYQ",
		kid: "bsky-test",
	});

	it("is a provider secret group of one key", () => {
		expect(providerSecretGroups).toContainEqual({
			provider: "bluesky",
			keys: ["BLUESKY_CLIENT_PRIVATE_JWK"],
		});
	});

	it.each([
		["web", webEnvSchema, webEnv],
		["jobs", jobsEnvSchema, jobsEnv],
	] as const)(
		"%s: accepts a missing or empty key and a valid JWK",
		(worker, schema, makeEnv) => {
			expect(() => checkEnv(worker, schema, makeEnv())).not.toThrow();
			expect(() =>
				checkEnv(worker, schema, {
					...makeEnv(),
					BLUESKY_CLIENT_PRIVATE_JWK: "",
				}),
			).not.toThrow();
			expect(() =>
				checkEnv(worker, schema, {
					...makeEnv(),
					BLUESKY_CLIENT_PRIVATE_JWK: JWK,
				}),
			).not.toThrow();
		},
	);

	it.each([
		["web", webEnvSchema, webEnv],
		["jobs", jobsEnvSchema, jobsEnv],
	] as const)(
		"%s: rejects a key that is not an ES256 JWK with a kid, and never echoes it",
		(worker, schema, makeEnv) => {
			const withoutKid = JSON.stringify({ ...JSON.parse(JWK), kid: undefined });
			const publicOnly = JSON.stringify({ ...JSON.parse(JWK), d: undefined });
			for (const bad of ["not json", "{}", withoutKid, publicOnly]) {
				const env = { ...makeEnv(), BLUESKY_CLIENT_PRIVATE_JWK: bad };
				expect(missingOf(() => checkEnv(worker, schema, env))).toEqual([
					"BLUESKY_CLIENT_PRIVATE_JWK",
				]);
			}
		},
	);
});

describe("YouTube client", () => {
	it("is a provider secret group of the client id and the client secret", () => {
		expect(providerSecretGroups).toContainEqual({
			provider: "youtube",
			keys: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET"],
		});
	});

	it.each([
		["web", webEnvSchema, webEnv],
		["jobs", jobsEnvSchema, jobsEnv],
	] as const)(
		"%s: accepts none, both and an empty pair",
		(worker, schema, makeEnv) => {
			expect(() => checkEnv(worker, schema, makeEnv())).not.toThrow();
			expect(() =>
				checkEnv(worker, schema, {
					...makeEnv(),
					YOUTUBE_CLIENT_ID: "",
					YOUTUBE_CLIENT_SECRET: "",
				}),
			).not.toThrow();
			expect(() =>
				checkEnv(worker, schema, {
					...makeEnv(),
					YOUTUBE_CLIENT_ID: "id",
					YOUTUBE_CLIENT_SECRET: "secret",
					YOUTUBE_OAUTH_TESTING: "1",
				}),
			).not.toThrow();
		},
	);

	it.each([
		["web", webEnvSchema, webEnv],
		["jobs", jobsEnvSchema, jobsEnv],
	] as const)(
		"%s: accepts X_MONTHLY_LIMIT_USD as an optional text",
		(worker, schema, makeEnv) => {
			expect(() =>
				checkEnv(worker, schema, { ...makeEnv(), X_MONTHLY_LIMIT_USD: "10" }),
			).not.toThrow();
			expect(() =>
				checkEnv(worker, schema, { ...makeEnv(), X_MONTHLY_LIMIT_USD: "" }),
			).not.toThrow();
		},
	);

	it.each([
		["web", webEnvSchema, webEnv],
		["jobs", jobsEnvSchema, jobsEnv],
	] as const)(
		"%s: a partial pair fails and names the missing key only",
		(worker, schema, makeEnv) => {
			const onlyId = { ...makeEnv(), YOUTUBE_CLIENT_ID: "id" };
			expect(missingOf(() => checkEnv(worker, schema, onlyId))).toEqual([
				"YOUTUBE_CLIENT_SECRET",
			]);
			const onlySecret = {
				...makeEnv(),
				YOUTUBE_CLIENT_ID: "",
				YOUTUBE_CLIENT_SECRET: "s3cret-value",
			};
			const error = (() => {
				try {
					checkEnv(worker, schema, onlySecret);
				} catch (caught) {
					return caught;
				}
			})();
			expect(String(error)).toContain("YOUTUBE_CLIENT_ID");
			expect(String(error)).not.toContain("s3cret-value");
		},
	);
});

describe("LinkedIn client", () => {
	it("is a provider secret group of the client id and the client secret", () => {
		expect(providerSecretGroups).toContainEqual({
			provider: "linkedin",
			keys: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
		});
	});

	it.each([
		["web", webEnvSchema, webEnv],
		["jobs", jobsEnvSchema, jobsEnv],
	] as const)(
		"%s: accepts none, both and an empty pair",
		(worker, schema, makeEnv) => {
			expect(() => checkEnv(worker, schema, makeEnv())).not.toThrow();
			expect(() =>
				checkEnv(worker, schema, {
					...makeEnv(),
					LINKEDIN_CLIENT_ID: "",
					LINKEDIN_CLIENT_SECRET: "",
				}),
			).not.toThrow();
			expect(() =>
				checkEnv(worker, schema, {
					...makeEnv(),
					LINKEDIN_CLIENT_ID: "id",
					LINKEDIN_CLIENT_SECRET: "secret",
				}),
			).not.toThrow();
		},
	);

	it.each([
		["web", webEnvSchema, webEnv],
		["jobs", jobsEnvSchema, jobsEnv],
	] as const)(
		"%s: a partial pair fails and names the missing key only",
		(worker, schema, makeEnv) => {
			const onlyId = { ...makeEnv(), LINKEDIN_CLIENT_ID: "id" };
			expect(missingOf(() => checkEnv(worker, schema, onlyId))).toEqual([
				"LINKEDIN_CLIENT_SECRET",
			]);
			const onlySecret = {
				...makeEnv(),
				LINKEDIN_CLIENT_ID: "",
				LINKEDIN_CLIENT_SECRET: "s3cret-value",
			};
			const error = (() => {
				try {
					checkEnv(worker, schema, onlySecret);
				} catch (caught) {
					return caught;
				}
			})();
			expect(String(error)).toContain("LINKEDIN_CLIENT_ID");
			expect(String(error)).not.toContain("s3cret-value");
		},
	);
});

describe("X client", () => {
	it("is a provider secret group of the client id and the client secret", () => {
		expect(providerSecretGroups).toContainEqual({
			provider: "x",
			keys: ["X_CLIENT_ID", "X_CLIENT_SECRET"],
		});
	});

	it.each([
		["web", webEnvSchema, webEnv],
		["jobs", jobsEnvSchema, jobsEnv],
	] as const)(
		"%s: accepts none, both and an empty pair",
		(worker, schema, makeEnv) => {
			expect(() => checkEnv(worker, schema, makeEnv())).not.toThrow();
			expect(() =>
				checkEnv(worker, schema, {
					...makeEnv(),
					X_CLIENT_ID: "",
					X_CLIENT_SECRET: "",
				}),
			).not.toThrow();
			expect(() =>
				checkEnv(worker, schema, {
					...makeEnv(),
					X_CLIENT_ID: "id",
					X_CLIENT_SECRET: "secret",
				}),
			).not.toThrow();
		},
	);

	it.each([
		["web", webEnvSchema, webEnv],
		["jobs", jobsEnvSchema, jobsEnv],
	] as const)(
		"%s: a partial pair fails and names the missing key only",
		(worker, schema, makeEnv) => {
			const onlyId = { ...makeEnv(), X_CLIENT_ID: "id" };
			expect(missingOf(() => checkEnv(worker, schema, onlyId))).toEqual([
				"X_CLIENT_SECRET",
			]);
			const onlySecret = {
				...makeEnv(),
				X_CLIENT_ID: "",
				X_CLIENT_SECRET: "s3cret-value",
			};
			const error = (() => {
				try {
					checkEnv(worker, schema, onlySecret);
				} catch (caught) {
					return caught;
				}
			})();
			expect(String(error)).toContain("X_CLIENT_ID");
			expect(String(error)).not.toContain("s3cret-value");
		},
	);
});

describe("TikTok app", () => {
	it("is a provider secret group of the client key and the client secret", () => {
		expect(providerSecretGroups).toContainEqual({
			provider: "tiktok",
			keys: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"],
		});
	});

	it.each([
		["web", webEnvSchema, webEnv],
		["jobs", jobsEnvSchema, jobsEnv],
	] as const)(
		"%s: accepts none, both, an empty pair and TIKTOK_AUDITED",
		(worker, schema, makeEnv) => {
			expect(() => checkEnv(worker, schema, makeEnv())).not.toThrow();
			expect(() =>
				checkEnv(worker, schema, {
					...makeEnv(),
					TIKTOK_CLIENT_KEY: "",
					TIKTOK_CLIENT_SECRET: "",
				}),
			).not.toThrow();
			expect(() =>
				checkEnv(worker, schema, {
					...makeEnv(),
					TIKTOK_CLIENT_KEY: "key",
					TIKTOK_CLIENT_SECRET: "secret",
					TIKTOK_AUDITED: "1",
				}),
			).not.toThrow();
		},
	);

	it.each([
		["web", webEnvSchema, webEnv],
		["jobs", jobsEnvSchema, jobsEnv],
	] as const)(
		"%s: one key alone fails and names the other",
		(worker, schema, makeEnv) => {
			expect(
				missingOf(() =>
					checkEnv(worker, schema, { ...makeEnv(), TIKTOK_CLIENT_KEY: "key" }),
				),
			).toEqual(["TIKTOK_CLIENT_SECRET"]);
			expect(
				missingOf(() =>
					checkEnv(worker, schema, {
						...makeEnv(),
						TIKTOK_CLIENT_SECRET: "secret",
					}),
				),
			).toEqual(["TIKTOK_CLIENT_KEY"]);
		},
	);
});

describe("Buffer app", () => {
	it("is a provider secret group of the client id and the client secret", () => {
		expect(providerSecretGroups).toContainEqual({
			provider: "buffer",
			keys: ["BUFFER_CLIENT_ID", "BUFFER_CLIENT_SECRET"],
		});
	});

	it.each([
		["web", webEnvSchema, webEnv],
		["jobs", jobsEnvSchema, jobsEnv],
	] as const)(
		"%s: accepts none, both and an empty pair",
		(worker, schema, makeEnv) => {
			expect(() => checkEnv(worker, schema, makeEnv())).not.toThrow();
			expect(() =>
				checkEnv(worker, schema, {
					...makeEnv(),
					BUFFER_CLIENT_ID: "",
					BUFFER_CLIENT_SECRET: "",
				}),
			).not.toThrow();
			expect(() =>
				checkEnv(worker, schema, {
					...makeEnv(),
					BUFFER_CLIENT_ID: "id",
					BUFFER_CLIENT_SECRET: "secret",
				}),
			).not.toThrow();
		},
	);

	it.each([
		["web", webEnvSchema, webEnv],
		["jobs", jobsEnvSchema, jobsEnv],
	] as const)(
		"%s: BUFFER_CLIENT_ID alone fails and names the other",
		(worker, schema, makeEnv) => {
			expect(
				missingOf(() =>
					checkEnv(worker, schema, { ...makeEnv(), BUFFER_CLIENT_ID: "id" }),
				),
			).toEqual(["BUFFER_CLIENT_SECRET"]);
		},
	);
});
