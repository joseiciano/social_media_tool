import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Cred, PublishCtx } from "../../contract/types";
import { xAdapter } from "./adapter";
import {
	createFakeX,
	FAKE_CLIENT_ID,
	FAKE_CLIENT_SECRET,
	FAKE_X_ACCOUNT_1,
} from "./fake-x";
import type { XSecret } from "./secret";
import {
	fakeVideoSource,
	patternBytes,
	recordingCtx,
	xCred,
	xPublishInput,
} from "./test-support";

const DEC = new Date("2026-12-10T12:00:00Z");
const SPEND_KEYS = [
	"x-spend:2026-12",
	"x-spend-logged:2026-12:50",
	"x-spend-logged:2026-12:80",
	"x-spend-logged:2026-12:100",
];
const KV = env.HEARTBEAT_KV;

const SENTINEL_CLIENT_SECRET = "SWEEP-client-secret-7c1f9d2e";
const SENTINEL_CODE = "SWEEP-auth-code-3b8a5e60";
const SENTINEL_VERIFIER = "SWEEP-verifier-91d4c7aa";
const SENTINEL_ACCESS = "SWEEP-access-token-5e2b8f13";
const SENTINEL_REFRESH = "SWEEP-refresh-token-a04c6d77";
const HOSTILE = [
	SENTINEL_CLIENT_SECRET,
	SENTINEL_CODE,
	SENTINEL_VERIFIER,
	SENTINEL_ACCESS,
	SENTINEL_REFRESH,
];

const REDIRECT = "https://app.example/connect/x/callback";
const BASIC_SENT = `Basic ${btoa(`${FAKE_CLIENT_ID}:${SENTINEL_CLIENT_SECRET}`)}`;
const BASIC_FAKE = `Basic ${btoa(`${FAKE_CLIENT_ID}:${FAKE_CLIENT_SECRET}`)}`;

const sweepEnv = {
	...env,
	X_CLIENT_ID: FAKE_CLIENT_ID,
	X_CLIENT_SECRET: SENTINEL_CLIENT_SECRET,
	X_MONTHLY_LIMIT_USD: "0.06",
};

type Seen = { lines: string[]; secrets: Set<string> };

const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;

function spyOnConsole(lines: string[]) {
	for (const method of consoleMethods) {
		vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
			lines.push(args.map((arg) => safeText(arg)).join(" "));
		});
	}
}

function safeText(value: unknown): string {
	if (typeof value === "string") return value;
	if (value instanceof Error) return `${value.name} ${value.message}`;
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
}

function errorText(error: unknown): string {
	if (!(error instanceof Error)) return safeText(error);
	const user = (error as { userMessage?: unknown }).userMessage;
	return `${error.name} ${error.message} ${typeof user === "string" ? user : ""} ${error.stack ?? ""} ${safeText(error.cause)}`;
}

/** The fake X, with the sentinel client secret accepted and every token it issues recorded as a secret. */
function sweepFake(seen: Seen, options: Parameters<typeof createFakeX>[0]) {
	const fake = createFakeX(options);
	const fetchThroughFake = (async (
		input: RequestInfo | URL,
		init?: RequestInit,
	) => {
		const request = new Request(input, init);
		if (request.headers.get("authorization") === BASIC_SENT) {
			request.headers.set("authorization", BASIC_FAKE);
		}
		const response = await fake.fetch(request);
		if (new URL(request.url).pathname === "/2/oauth2/token") {
			const answer = (await response.clone().json()) as {
				access_token?: string;
				refresh_token?: string;
			};
			if (answer.access_token) seen.secrets.add(answer.access_token);
			if (answer.refresh_token) seen.secrets.add(answer.refresh_token);
		}
		return response;
	}) as typeof fetch;
	return { fake, fetch: fetchThroughFake };
}

function sweepCtx(seen: Seen, fetchImpl: typeof fetch): PublishCtx {
	return recordingCtx({
		env: sweepEnv,
		fetch: fetchImpl,
		now: () => DEC,
		log: (message, fields) => {
			seen.lines.push(`${message} ${safeText(fields ?? {})}`);
		},
	}).ctx;
}

function expectNoSecret(seen: Seen, errors: string[]) {
	const everything = [...seen.lines, ...errors];
	expect(everything.length).toBeGreaterThan(0);
	for (const secret of seen.secrets) {
		for (const text of everything) {
			expect(text.includes(secret), `a log or error holds ${secret}`).toBe(
				false,
			);
		}
	}
}

beforeEach(async () => {
	await Promise.all(SPEND_KEYS.map((key) => KV.delete(key)));
});
afterEach(async () => {
	vi.restoreAllMocks();
	await Promise.all(SPEND_KEYS.map((key) => KV.delete(key)));
});

describe("no secret reaches a log or an error message", () => {
	it("holds across connect, refresh, publish, metrics, delete and revoke", async () => {
		const seen: Seen = {
			lines: [],
			secrets: new Set([SENTINEL_CLIENT_SECRET, SENTINEL_VERIFIER]),
		};
		spyOnConsole(seen.lines);
		const { fake, fetch: fakeFetch } = sweepFake(seen, {});
		const ctx = sweepCtx(seen, fakeFetch);
		const errors: string[] = [];

		const started = await xAdapter.beginAuthorization(ctx, {
			redirectUri: REDIRECT,
			state: "state-sweep",
		});
		const verifier = (started.pending as { verifier: string }).verifier;
		seen.secrets.add(verifier);
		const params = fake.approve(FAKE_X_ACCOUNT_1);
		const code = params.get("code");
		if (code) seen.secrets.add(code);

		const connected = await xAdapter.completeAuthorization(ctx, {
			redirectUri: REDIRECT,
			params,
			pending: started.pending,
		});
		const first = connected.credential;
		const cred: Cred<XSecret> = xCred({
			externalAccountId: first.externalAccountId,
			secret: first.secret,
		});

		const refreshed = await xAdapter.refresh?.(ctx, cred);
		const second = refreshed ? { ...cred, secret: refreshed.secret } : cred;

		const bytes = patternBytes(5 * 1024 * 1024);
		const published = await xAdapter.publish(
			ctx,
			xPublishInput("sweep-key", { video: fakeVideoSource(bytes) }),
			second,
		);
		expect(published.externalPostId).toBeTruthy();

		const channel = xPublishInput("k").channel;
		await xAdapter.fetchPostMetrics?.(ctx, second, channel, [
			published.externalPostId,
		]);
		await xAdapter.fetchAccountMetrics?.(ctx, second, channel);
		await xAdapter.deletePost?.(ctx, second, channel, published.externalPostId);
		await xAdapter.revoke?.(ctx, second);

		expect(seen.secrets.size).toBeGreaterThanOrEqual(6);
		expect(
			seen.lines.some((line) => line.startsWith("x_spend_threshold")),
		).toBe(true);
		expectNoSecret(seen, errors);
	});

	const hostileAnswers: Array<{ status: number; body: string }> = [
		400, 401, 402, 403, 429, 500, 502,
	].flatMap((status) => [
		{
			status,
			body: JSON.stringify({
				error: "invalid_request",
				error_description: HOSTILE.join(" "),
				detail: HOSTILE,
			}),
		},
		{ status, body: HOSTILE.join(" ") },
	]);
	hostileAnswers.push({ status: 200, body: HOSTILE.join(" ") });
	hostileAnswers.push({
		status: 200,
		body: JSON.stringify({ data: { id: HOSTILE.join(" "), nope: HOSTILE } }),
	});
	hostileAnswers.push({
		status: 201,
		body: JSON.stringify({ unexpected: HOSTILE }),
	});

	for (const answer of hostileAnswers) {
		it(`holds when X answers ${answer.status} with a body that repeats every secret (${answer.body.startsWith("{") ? "JSON" : "text"})`, async () => {
			const seen: Seen = { lines: [], secrets: new Set(HOSTILE) };
			spyOnConsole(seen.lines);
			const hostileFetch = (async () =>
				new Response(answer.body, {
					status: answer.status,
					headers: { "content-type": "application/json", "retry-after": "3" },
				})) as unknown as typeof fetch;
			const ctx = sweepCtx(seen, hostileFetch);
			const cred = xCred({
				secret: {
					accessToken: SENTINEL_ACCESS,
					refreshToken: SENTINEL_REFRESH,
					username: "firstaccount",
					name: "First Account",
				},
			});
			const channel = xPublishInput("k").channel;
			const errors: string[] = [];
			const attempt = async (run: () => Promise<unknown>) => {
				try {
					await run();
				} catch (error) {
					errors.push(errorText(error));
				}
			};

			await attempt(() =>
				xAdapter.completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params: new URLSearchParams({ code: SENTINEL_CODE, state: "s" }),
					pending: { verifier: SENTINEL_VERIFIER },
				}),
			);
			await attempt(() => xAdapter.refresh?.(ctx, cred) ?? Promise.resolve());
			await attempt(() => xAdapter.revoke?.(ctx, cred) ?? Promise.resolve());
			await attempt(() =>
				xAdapter.publish(
					ctx,
					xPublishInput("hostile", { video: fakeVideoSource() }),
					cred,
				),
			);
			await attempt(
				() =>
					xAdapter.fetchPostMetrics?.(ctx, cred, channel, ["1", "2"]) ??
					Promise.resolve(),
			);
			await attempt(
				() =>
					xAdapter.fetchAccountMetrics?.(ctx, cred, channel) ??
					Promise.resolve(),
			);
			await attempt(
				() =>
					xAdapter.deletePost?.(ctx, cred, channel, "1") ?? Promise.resolve(),
			);

			expect(errors.length).toBeGreaterThan(0);
			expectNoSecret(seen, errors);
		});
	}

	it("holds when X names a secret in a failed video's error message", async () => {
		const seen: Seen = {
			lines: [],
			secrets: new Set([SENTINEL_CLIENT_SECRET, SENTINEL_ACCESS]),
		};
		spyOnConsole(seen.lines);
		const { fetch: fakeFetch } = sweepFake(seen, {
			media: {
				finalizeInfo: {
					state: "failed",
					error: {
						code: 3,
						name: `Bad ${SENTINEL_ACCESS}`,
						message: `${SENTINEL_ACCESS} ${SENTINEL_CLIENT_SECRET}`,
					},
				},
			},
		});
		const ctx = sweepCtx(seen, fakeFetch);
		const errors: string[] = [];
		try {
			await xAdapter.publish(
				ctx,
				xPublishInput("failed-media", { video: fakeVideoSource() }),
				xCred({
					secret: {
						accessToken: SENTINEL_ACCESS,
						refreshToken: SENTINEL_REFRESH,
						username: "firstaccount",
						name: "First Account",
					},
				}),
			);
		} catch (error) {
			errors.push(errorText(error));
		}
		expect(errors).toHaveLength(1);
		expectNoSecret(seen, errors);
	});

	it("holds when the monthly limit pauses X", async () => {
		const seen: Seen = { lines: [], secrets: new Set(HOSTILE) };
		spyOnConsole(seen.lines);
		await KV.put("x-spend:2026-12", "60");
		const ctx = sweepCtx(seen, (() => {
			throw new Error("The paused publish must not call X.");
		}) as unknown as typeof fetch);
		const errors: string[] = [];
		try {
			await xAdapter.publish(
				ctx,
				xPublishInput("paused", { video: fakeVideoSource() }),
				xCred({
					secret: {
						accessToken: SENTINEL_ACCESS,
						refreshToken: SENTINEL_REFRESH,
						username: "firstaccount",
						name: "First Account",
					},
				}),
			);
		} catch (error) {
			errors.push(errorText(error));
		}
		expect(errors[0]).toContain("paused");
		seen.lines.push("sweep-marker");
		expectNoSecret(seen, errors);
	});

	it("catches a secret when one is added to a log line (the sweep can fail)", () => {
		const seen: Seen = { lines: [], secrets: new Set([SENTINEL_ACCESS]) };
		seen.lines.push(`x_spend_threshold ${SENTINEL_ACCESS}`);
		expect(() => expectNoSecret(seen, [])).toThrow();
	});
});
