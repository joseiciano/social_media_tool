import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Cred, PublishCtx } from "../../contract/types";
import { tiktokAdapter } from "./adapter";
import {
	createFakeTikTok,
	FAKE_CLIENT_KEY,
	FAKE_CLIENT_SECRET,
	FAKE_TIKTOK_ACCOUNT_1,
	type FakeTikTokOptions,
} from "./fake-tiktok";
import type { TikTokSecret } from "./secret";
import {
	fakeVideoSource,
	patternBytes,
	recordingCtx,
	tiktokChannel,
	tiktokCred,
	tiktokPublishInput,
} from "./test-support";

const SENTINEL_CLIENT_SECRET = "SWEEP-client-secret-7c1f9d2e";
const SENTINEL_CODE = "SWEEP-auth-code-3b8a5e60";
const SENTINEL_ACCESS = "SWEEP-access-token-5e2b8f13";
const SENTINEL_REFRESH = "SWEEP-refresh-token-a04c6d77";
const SENTINEL_UPLOAD_ID = "SWEEP-upload-id-62d0e9b4";
const SENTINEL_UPLOAD_TOKEN = "SWEEP-upload-token-d81f3c55";
const SENTINEL_UPLOAD_URL = `https://open-upload.tiktokapis.com/video/?upload_id=${SENTINEL_UPLOAD_ID}&upload_token=${SENTINEL_UPLOAD_TOKEN}`;
const HOSTILE = [
	SENTINEL_CLIENT_SECRET,
	SENTINEL_CODE,
	SENTINEL_ACCESS,
	SENTINEL_REFRESH,
	SENTINEL_UPLOAD_ID,
	SENTINEL_UPLOAD_TOKEN,
	SENTINEL_UPLOAD_URL,
];

const REDIRECT = "https://app.example/connect/tiktok/callback";
const SIGNED_IN: TikTokSecret = {
	accessToken: SENTINEL_ACCESS,
	refreshToken: SENTINEL_REFRESH,
	openId: FAKE_TIKTOK_ACCOUNT_1.openId,
	username: "firstcreator",
	displayName: "First Creator",
};

const sweepEnv: Env = {
	...env,
	TIKTOK_CLIENT_KEY: FAKE_CLIENT_KEY,
	TIKTOK_CLIENT_SECRET: SENTINEL_CLIENT_SECRET,
	TIKTOK_AUDITED: "1",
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

/** The fake TikTok, with the sentinel client secret accepted and every token it issues recorded as a secret. */
function sweepFetch(seen: Seen, options: FakeTikTokOptions) {
	const fake = createFakeTikTok(options);
	const through = (async (input: RequestInfo | URL, init?: RequestInit) => {
		let request = new Request(input, init);
		if (
			request.method === "POST" &&
			request.headers
				.get("content-type")
				?.startsWith("application/x-www-form-urlencoded")
		) {
			const form = new URLSearchParams(await request.clone().text());
			if (form.get("client_secret") === SENTINEL_CLIENT_SECRET) {
				form.set("client_secret", FAKE_CLIENT_SECRET);
				request = new Request(request.url, {
					method: request.method,
					headers: request.headers,
					body: form.toString(),
				});
			}
		}
		const response = await fake.fetch(request);
		if (new URL(request.url).pathname === "/v2/oauth/token/") {
			const answer = (await response.clone().json()) as {
				access_token?: string;
				refresh_token?: string;
			};
			if (answer.access_token) seen.secrets.add(answer.access_token);
			if (answer.refresh_token) seen.secrets.add(answer.refresh_token);
		}
		return response;
	}) as typeof fetch;
	return { fake, fetch: through };
}

function sweepCtx(seen: Seen, fetchImpl: typeof fetch): PublishCtx {
	return recordingCtx({
		env: sweepEnv,
		fetch: fetchImpl,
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

afterEach(() => vi.restoreAllMocks());

describe("no secret reaches a log or an error message", () => {
	it("holds across connect, options, refresh, publish, metrics and revoke", async () => {
		const seen: Seen = {
			lines: [],
			secrets: new Set([
				SENTINEL_CLIENT_SECRET,
				SENTINEL_UPLOAD_ID,
				SENTINEL_UPLOAD_TOKEN,
				SENTINEL_UPLOAD_URL,
			]),
		};
		spyOnConsole(seen.lines);
		const { fake, fetch: fakeFetch } = sweepFetch(seen, {
			creatorInfo: { comment_disabled: true },
			publish: {
				uploadUrl: SENTINEL_UPLOAD_URL,
				statuses: [
					{ status: "PROCESSING_UPLOAD" },
					{ status: "PUBLISH_COMPLETE" },
				],
			},
			metrics: {
				followerCount: 12,
				videos: { "7123456789012345678": { view_count: 3 } },
			},
		});
		const ctx = sweepCtx(seen, fakeFetch);
		const errors: string[] = [];
		errors.push("sweep-marker");

		const started = await tiktokAdapter.beginAuthorization(ctx, {
			redirectUri: REDIRECT,
			state: "state-sweep",
		});
		const params = fake.approve(FAKE_TIKTOK_ACCOUNT_1);
		const code = params.get("code");
		if (code) seen.secrets.add(code);
		const connected = await tiktokAdapter.completeAuthorization(ctx, {
			redirectUri: REDIRECT,
			params,
			pending: started.pending,
		});
		const first = connected.credential;
		const cred: Cred<TikTokSecret> = tiktokCred({
			externalAccountId: first.externalAccountId,
			secret: first.secret,
		});
		seen.secrets.add(first.secret.accessToken);
		seen.secrets.add(first.secret.refreshToken);

		const fields = await tiktokAdapter.describePostOptions(
			ctx,
			tiktokChannel,
			cred,
		);
		expect(fields.length).toBeGreaterThan(0);

		const refreshed = await tiktokAdapter.refresh?.(ctx, cred);
		const second = refreshed ? { ...cred, secret: refreshed.secret } : cred;
		seen.secrets.add(second.secret.accessToken);
		seen.secrets.add(second.secret.refreshToken);

		const published = await tiktokAdapter.publish(
			ctx,
			tiktokPublishInput("sweep-key", {
				video: fakeVideoSource(patternBytes(5 * 1024 * 1024)),
				options: { privacy: "SELF_ONLY", allowComments: true },
			}),
			second,
		);
		expect(published.externalPostId).toBeTruthy();
		expect(fake.uploaded().byteLength).toBe(5 * 1024 * 1024);

		await tiktokAdapter.fetchPostMetrics?.(ctx, second, tiktokChannel, [
			"7123456789012345678",
		]);
		await tiktokAdapter.fetchAccountMetrics?.(ctx, second, tiktokChannel);
		await tiktokAdapter.revoke?.(ctx, second);

		expect(
			seen.lines.some((line) =>
				line.startsWith("tiktok_interaction_forced_off"),
			),
		).toBe(true);
		expect(seen.secrets.size).toBeGreaterThanOrEqual(8);
		expectNoSecret(seen, errors);
	});

	const hostileAnswers: Array<{ status: number; body: string }> = [
		400, 401, 403, 429, 500, 502,
	].flatMap((status) => [
		{
			status,
			body: JSON.stringify({
				error: "invalid_request",
				error_description: HOSTILE.join(" "),
				data: { upload_url: SENTINEL_UPLOAD_URL },
			}),
		},
		{
			status,
			body: JSON.stringify({
				data: {},
				error: {
					code: HOSTILE.join(" "),
					message: HOSTILE.join(" "),
					log_id: HOSTILE.join(" "),
				},
			}),
		},
		{ status, body: HOSTILE.join(" ") },
	]);
	hostileAnswers.push({ status: 200, body: HOSTILE.join(" ") });
	hostileAnswers.push({
		status: 200,
		body: JSON.stringify({
			data: {
				publish_id: HOSTILE.join(" "),
				upload_url: SENTINEL_UPLOAD_URL,
				status: HOSTILE.join(" "),
				fail_reason: HOSTILE.join(" "),
				user: { open_id: HOSTILE.join(" ") },
			},
			error: { code: "ok", message: HOSTILE.join(" ") },
		}),
	});
	hostileAnswers.push({
		status: 201,
		body: JSON.stringify({ unexpected: HOSTILE }),
	});

	for (const answer of hostileAnswers) {
		it(`holds when TikTok answers ${answer.status} with a body that repeats every secret (${answer.body.startsWith("{") ? "JSON" : "text"})`, async () => {
			const seen: Seen = { lines: [], secrets: new Set(HOSTILE) };
			spyOnConsole(seen.lines);
			const hostileFetch = (async () =>
				new Response(answer.body, {
					status: answer.status,
					headers: { "content-type": "application/json", "retry-after": "3" },
				})) as unknown as typeof fetch;
			const ctx = sweepCtx(seen, hostileFetch);
			const cred = tiktokCred({ secret: SIGNED_IN });
			const errors: string[] = [];
			const attempt = async (run: () => Promise<unknown>) => {
				try {
					await run();
				} catch (error) {
					errors.push(errorText(error));
				}
			};

			await attempt(() =>
				tiktokAdapter.completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params: new URLSearchParams({ code: SENTINEL_CODE, state: "s" }),
					pending: {},
				}),
			);
			await attempt(
				() => tiktokAdapter.refresh?.(ctx, cred) ?? Promise.resolve(),
			);
			await attempt(() =>
				tiktokAdapter.describePostOptions(ctx, tiktokChannel, cred),
			);
			await attempt(() =>
				tiktokAdapter.publish(
					ctx,
					tiktokPublishInput("hostile", { video: fakeVideoSource() }),
					cred,
				),
			);
			await attempt(
				() =>
					tiktokAdapter.fetchPostMetrics?.(ctx, cred, tiktokChannel, [
						"7123456789012345678",
					]) ?? Promise.resolve(),
			);
			await attempt(
				() =>
					tiktokAdapter.fetchAccountMetrics?.(ctx, cred, tiktokChannel) ??
					Promise.resolve(),
			);
			await attempt(
				() => tiktokAdapter.revoke?.(ctx, cred) ?? Promise.resolve(),
			);

			expect(errors.length).toBeGreaterThan(0);
			expectNoSecret(seen, errors);
		});
	}

	it("holds when TikTok names a secret as the failure reason of a post", async () => {
		const seen: Seen = { lines: [], secrets: new Set(HOSTILE) };
		spyOnConsole(seen.lines);
		const { fetch: fakeFetch } = sweepFetch(seen, {
			otherTokens: FAKE_TIKTOK_ACCOUNT_1,
			publish: {
				uploadUrl: SENTINEL_UPLOAD_URL,
				statuses: [{ status: "FAILED", fail_reason: HOSTILE.join(" ") }],
			},
		});
		const ctx = sweepCtx(seen, fakeFetch);
		const errors: string[] = [];
		try {
			await tiktokAdapter.publish(
				ctx,
				tiktokPublishInput("failed", { video: fakeVideoSource() }),
				tiktokCred({ secret: SIGNED_IN }),
			);
		} catch (error) {
			errors.push(errorText(error));
		}
		expect(errors).toHaveLength(1);
		expectNoSecret(seen, errors);
	});

	it("holds when TikTok names a secret as the creator info refusal code", async () => {
		const seen: Seen = { lines: [], secrets: new Set(HOSTILE) };
		spyOnConsole(seen.lines);
		const { fetch: fakeFetch } = sweepFetch(seen, {
			otherTokens: FAKE_TIKTOK_ACCOUNT_1,
			creatorInfoFailure: { status: 403, code: HOSTILE.join(" ") },
		});
		const ctx = sweepCtx(seen, fakeFetch);
		const errors: string[] = [];
		for (const run of [
			() =>
				tiktokAdapter.describePostOptions(
					ctx,
					tiktokChannel,
					tiktokCred({ secret: SIGNED_IN }),
				),
			() =>
				tiktokAdapter.publish(
					ctx,
					tiktokPublishInput("refused", { video: fakeVideoSource() }),
					tiktokCred({ secret: SIGNED_IN }),
				),
		]) {
			try {
				await run();
			} catch (error) {
				errors.push(errorText(error));
			}
		}
		expect(errors).toHaveLength(2);
		expectNoSecret(seen, errors);
	});

	it("treats an inherited object key as an unknown reason", async () => {
		const seen: Seen = { lines: [], secrets: new Set(HOSTILE) };
		spyOnConsole(seen.lines);
		const { fetch: fakeFetch } = sweepFetch(seen, {
			otherTokens: FAKE_TIKTOK_ACCOUNT_1,
			publish: { statuses: [{ status: "FAILED", fail_reason: "constructor" }] },
		});
		const ctx = sweepCtx(seen, fakeFetch);
		const error = await tiktokAdapter
			.publish(
				ctx,
				tiktokPublishInput("inherited", { video: fakeVideoSource() }),
				tiktokCred({ secret: SIGNED_IN }),
			)
			.catch((caught: unknown) => caught);
		expect((error as { userMessage?: unknown }).userMessage).toEqual(
			expect.stringContaining("did not publish"),
		);
	});

	it("catches a secret when one is added to a log line (the sweep can fail)", () => {
		const seen: Seen = { lines: [], secrets: new Set([SENTINEL_ACCESS]) };
		seen.lines.push(`tiktok_creator_info_refused ${SENTINEL_ACCESS}`);
		expect(() => expectNoSecret(seen, [])).toThrow();
	});
});
