import { env } from "cloudflare:workers";
import { createTestUsers } from "@app/testing";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { Cred, PublishCtx } from "../../contract/types";
import { cleanupBufferPosts } from "./account-deletion";
import { insertBufferPost } from "./buffer-post-store";
import {
	createFakeBuffer,
	FAKE_BUFFER_CLIENT_ID,
	FAKE_BUFFER_CLIENT_SECRET,
	type FakeBufferOptions,
	ORGANIZATION_1,
	ORGANIZATION_2,
} from "./fake-buffer-http";
import type { BufferSecret } from "./secret";
import {
	bufferChannel,
	bufferCred,
	bufferEnv,
	bufferPublishInput,
	fakeVideoSource,
	recordingCtx,
	seedPublishTarget,
	testBufferAdapter,
} from "./test-support";

const SENTINEL_CLIENT_SECRET = "SWEEP-client-secret-7c1f9d2e";
const SENTINEL_CODE = "SWEEP-auth-code-3b8a5e60";
const SENTINEL_ACCESS = "SWEEP-access-token-5e2b8f13";
const SENTINEL_REFRESH = "SWEEP-refresh-token-a04c6d77";
const SENTINEL_LINK =
	"https://app.example/files/public/SWEEP-link-id-91d3c4aa.SWEEP-link-mac-62d0e9b4/video.mp4";

/** What an API answer may repeat: the token the call sent, the client secret and the public link. */
const API_HOSTILE = [SENTINEL_ACCESS, SENTINEL_CLIENT_SECRET, SENTINEL_LINK];
/** What a token endpoint answer may repeat: everything the call sent. */
const TOKEN_HOSTILE = [
	SENTINEL_CLIENT_SECRET,
	SENTINEL_CODE,
	SENTINEL_ACCESS,
	SENTINEL_REFRESH,
];

const REDIRECT = "https://app.example/connect/buffer/callback";
const SIGNED_IN: BufferSecret = {
	accessToken: SENTINEL_ACCESS,
	refreshToken: SENTINEL_REFRESH,
	organizationId: ORGANIZATION_1.id,
};

const sweepEnv: Env = {
	...bufferEnv,
	BUFFER_CLIENT_ID: FAKE_BUFFER_CLIENT_ID,
	BUFFER_CLIENT_SECRET: SENTINEL_CLIENT_SECRET,
};

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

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

/** The secrets that appear in a log line or an error text. Empty when none does. */
function leaksOf(seen: Seen, errors: string[]): string[] {
	const found: string[] = [];
	for (const secret of seen.secrets) {
		for (const text of [...seen.lines, ...errors]) {
			if (text.includes(secret)) found.push(secret);
		}
	}
	return found;
}

function expectNoSecret(seen: Seen, errors: string[]) {
	expect(seen.lines.length + errors.length).toBeGreaterThan(0);
	expect(leaksOf(seen, errors)).toEqual([]);
}

/** The fake Buffer with the sentinel client secret accepted, and every token it issues recorded as a secret. */
function sweepFetch(seen: Seen, options: FakeBufferOptions = {}) {
	const fake = createFakeBuffer(options);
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
				form.set("client_secret", FAKE_BUFFER_CLIENT_SECRET);
				request = new Request(request.url, {
					method: request.method,
					headers: request.headers,
					body: form.toString(),
				});
			}
		}
		const response = await fake.fetch(request);
		if (new URL(request.url).hostname === "auth.buffer.com") {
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
	const base = recordingCtx(fetchImpl).ctx;
	return {
		...base,
		env: sweepEnv,
		log: (message, fields) => {
			seen.lines.push(`${message} ${safeText(fields ?? {})}`);
		},
	};
}

function newSeen(secrets: string[]): Seen {
	return { lines: [], secrets: new Set(secrets) };
}

afterEach(() => vi.restoreAllMocks());

describe("no secret reaches a log or an error message", () => {
	it("holds across connect, listing, refresh, publish, status, deletion and the 429 log", async () => {
		const seen = newSeen([
			SENTINEL_CLIENT_SECRET,
			SENTINEL_LINK,
			"SWEEP-link-id-91d3c4aa",
			"SWEEP-link-mac-62d0e9b4",
			"fake-access-0",
			"fake-refresh-0",
		]);
		spyOnConsole(seen.lines);
		const { fake, fetch: fakeFetch } = sweepFetch(seen, {
			organizations: [ORGANIZATION_1, ORGANIZATION_2],
			knownAccessTokens: ["fake-access-0"],
			postAnswers: [
				{ status: "sending" },
				{ status: "sent", externalLink: "https://x.com/a/status/1" },
			],
		});
		const ctx = sweepCtx(seen, fakeFetch);

		const started = await testBufferAdapter.beginAuthorization(ctx, {
			redirectUri: REDIRECT,
			state: "state-sweep",
		});
		const params = fake.approve(started.url);
		const code = params.get("code");
		if (code) seen.secrets.add(code);
		const connected = await testBufferAdapter.completeAuthorization(ctx, {
			redirectUri: REDIRECT,
			params,
			pending: started.pending,
		});
		const first = connected.credential;
		seen.secrets.add(first.secret.accessToken);
		seen.secrets.add(first.secret.refreshToken);
		const unpicked = bufferCred({
			externalAccountId: first.externalAccountId,
			secret: first.secret,
		});
		const organizations = await testBufferAdapter.listAccounts(
			ctx,
			unpicked,
			"x",
		);
		expect(organizations).toHaveLength(2);
		const picked = await testBufferAdapter.selectOrganization?.(
			ctx,
			unpicked,
			ORGANIZATION_1.id,
		);
		const cred = bufferCred({
			externalAccountId: first.externalAccountId,
			secret: picked ?? first.secret,
		});
		expect((await testBufferAdapter.listAccounts(ctx, cred, "x")).length).toBe(
			1,
		);
		expect(await testBufferAdapter.planLimits?.(ctx, cred)).toEqual({
			channels: 3,
		});

		const refreshed = await testBufferAdapter.refresh?.(ctx, cred);
		const second = refreshed ? { ...cred, secret: refreshed.secret } : cred;
		seen.secrets.add(second.secret.accessToken);
		seen.secrets.add(second.secret.refreshToken);

		const target = await users.inRequest(() =>
			seedPublishTarget(users, "youtube"),
		);
		const published = await users.inRequest(() =>
			testBufferAdapter.publish(
				ctx,
				bufferPublishInput("sweep-key", {
					channel: target.channel,
					options: { title: "Sweep", privacy: "public", madeForKids: "no" },
					video: fakeVideoSource(undefined, {
						publicUrl: async () => SENTINEL_LINK,
					}),
				}),
				{ ...target.cred, secret: second.secret },
			),
		);
		expect(published.externalPostId).toBeTruthy();
		expect(
			fake.calls.some(
				(call) =>
					call.operation === "CreatePost" &&
					JSON.stringify(call.variables).includes(SENTINEL_LINK),
			),
		).toBe(true);

		await users.inRequest(() =>
			insertBufferPost({
				workspaceId: target.workspaceId,
				channelId: target.channel.id,
				credentialId: target.cred.credentialId,
				bufferPostId: "sweep-post-pending",
			}),
		);
		await cleanupBufferPosts(target.workspaceId, {
			env: sweepEnv,
			fetch: fakeFetch,
		});
		expect(
			fake.calls.filter((call) => call.operation === "DeletePost").length,
		).toBeGreaterThan(0);

		const limited = sweepFetch(seen, {
			knownAccessTokens: [SENTINEL_ACCESS],
			apiStatus: {
				status: 429,
				headers: {
					"retry-after": "30",
					ratelimit: '"15min";r=0;t=30',
					"ratelimit-policy": '"15min";q=110;w=900',
				},
			},
		});
		const errors: string[] = [];
		try {
			await testBufferAdapter.planLimits?.(
				sweepCtx(seen, limited.fetch),
				bufferCred({ secret: SIGNED_IN }),
			);
		} catch (error) {
			errors.push(errorText(error));
		}
		expect(errors).toHaveLength(1);
		expect(
			seen.lines.some(
				(line) =>
					line.startsWith("buffer_rate_limited") && line.includes("r=0;t=30"),
			),
		).toBe(true);
		expect(seen.secrets.size).toBeGreaterThanOrEqual(10);
		expectNoSecret(seen, errors);
	});

	const hostileApiAnswers: Array<{ status: number; body: string }> = [
		400, 401, 403, 429, 500, 502,
	].flatMap((status) => [
		{
			status,
			body: JSON.stringify({
				errors: [
					{
						message: API_HOSTILE.join(" "),
						extensions: { code: API_HOSTILE.join(" ") },
					},
				],
			}),
		},
		{ status, body: API_HOSTILE.join(" ") },
	]);
	hostileApiAnswers.push(
		{ status: 200, body: API_HOSTILE.join(" ") },
		{
			status: 200,
			body: JSON.stringify({
				data: null,
				errors: [
					{
						message: API_HOSTILE.join(" "),
						extensions: { code: API_HOSTILE.join(" ") },
					},
				],
			}),
		},
		{
			status: 200,
			body: JSON.stringify({
				data: {
					createPost: {
						__typename: API_HOSTILE.join(" "),
						message: API_HOSTILE.join(" "),
					},
				},
			}),
		},
		{
			status: 200,
			body: JSON.stringify({
				data: {
					createPost: {
						__typename: "PostActionSuccess",
						post: { id: API_HOSTILE.join(" "), status: "sending" },
					},
				},
			}),
		},
		{
			status: 200,
			body: JSON.stringify({
				data: {
					deletePost: {
						__typename: API_HOSTILE.join(" "),
						message: API_HOSTILE.join(" "),
					},
				},
			}),
		},
	);

	for (const answer of hostileApiAnswers) {
		it(`holds when Buffer's API answers ${answer.status} with a body that repeats every secret (${answer.body.startsWith("{") ? "JSON" : "text"})`, async () => {
			const seen = newSeen(API_HOSTILE);
			spyOnConsole(seen.lines);
			const hostileFetch = (async () =>
				new Response(answer.body, {
					status: answer.status,
					headers: { "content-type": "application/json", "retry-after": "3" },
				})) as unknown as typeof fetch;
			const ctx = sweepCtx(seen, hostileFetch);
			const cred: Cred<BufferSecret> = bufferCred({ secret: SIGNED_IN });
			const errors: string[] = [];
			const attempt = async (run: () => Promise<unknown>) => {
				try {
					await run();
				} catch (error) {
					errors.push(errorText(error));
				}
			};

			await attempt(() => testBufferAdapter.listAccounts(ctx, cred, "x"));
			await attempt(
				() => testBufferAdapter.planLimits?.(ctx, cred) ?? Promise.resolve(),
			);
			await attempt(() =>
				testBufferAdapter.selectOrganization(ctx, cred, ORGANIZATION_1.id),
			);
			await attempt(() =>
				testBufferAdapter.publish(
					ctx,
					bufferPublishInput("hostile", {
						channel: bufferChannel,
						video: fakeVideoSource(undefined, {
							publicUrl: async () => SENTINEL_LINK,
						}),
					}),
					cred,
				),
			);

			expect(errors.length).toBeGreaterThan(0);
			expectNoSecret(seen, errors);
		});
	}

	const hostileTokenAnswers: Array<{ status: number; body: string }> = [
		400, 401, 403, 429, 500, 502,
	].flatMap((status) => [
		{
			status,
			body: JSON.stringify({
				error: TOKEN_HOSTILE.join(" "),
				error_description: TOKEN_HOSTILE.join(" "),
			}),
		},
		{ status, body: TOKEN_HOSTILE.join(" ") },
	]);
	hostileTokenAnswers.push(
		{ status: 200, body: TOKEN_HOSTILE.join(" ") },
		{
			status: 200,
			body: JSON.stringify({
				access_token: SENTINEL_ACCESS,
				expires_in: TOKEN_HOSTILE.join(" "),
				scope: TOKEN_HOSTILE.join(" "),
			}),
		},
	);

	for (const answer of hostileTokenAnswers) {
		it(`holds when Buffer's token endpoint answers ${answer.status} with a body that repeats every secret (${answer.body.startsWith("{") ? "JSON" : "text"})`, async () => {
			const seen = newSeen(TOKEN_HOSTILE);
			spyOnConsole(seen.lines);
			const hostileFetch = (async () =>
				new Response(answer.body, {
					status: answer.status,
					headers: { "content-type": "application/json", "retry-after": "3" },
				})) as unknown as typeof fetch;
			const ctx = sweepCtx(seen, hostileFetch);
			const cred: Cred<BufferSecret> = bufferCred({ secret: SIGNED_IN });
			const errors: string[] = [];
			const attempt = async (run: () => Promise<unknown>) => {
				try {
					await run();
				} catch (error) {
					errors.push(errorText(error));
				}
			};

			await attempt(() =>
				testBufferAdapter.completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params: new URLSearchParams({ code: SENTINEL_CODE, state: "s" }),
					pending: { verifier: "v".repeat(64) },
				}),
			);
			await attempt(
				() => testBufferAdapter.refresh?.(ctx, cred) ?? Promise.resolve(),
			);

			expect(errors.length).toBeGreaterThan(0);
			expectNoSecret(seen, errors);
		});
	}

	it("holds when Buffer names a secret and the public link as the reason a post failed", async () => {
		const seen = newSeen(API_HOSTILE);
		spyOnConsole(seen.lines);
		const { fetch: fakeFetch } = sweepFetch(seen, {
			knownAccessTokens: [SENTINEL_ACCESS],
			postAnswers: [
				{
					status: "error",
					error: {
						message: `Could not fetch the video from ${SENTINEL_LINK} (${SENTINEL_ACCESS}, ${SENTINEL_CLIENT_SECRET})`,
					},
				},
			],
		});
		const target = await users.inRequest(() => seedPublishTarget(users, "x"));
		const errors: string[] = [];
		try {
			await users.inRequest(() =>
				testBufferAdapter.publish(
					sweepCtx(seen, fakeFetch),
					bufferPublishInput("failed", {
						channel: target.channel,
						video: fakeVideoSource(undefined, {
							publicUrl: async () => SENTINEL_LINK,
						}),
					}),
					{ ...target.cred, secret: SIGNED_IN },
				),
			);
		} catch (error) {
			errors.push(errorText(error));
		}
		expect(errors).toHaveLength(1);
		expect(errors[0]).toContain("Could not fetch the video from [link]");
		expectNoSecret(seen, errors);
	});

	it("holds when Buffer names a secret as the reason a post could not be created or deleted", async () => {
		const seen = newSeen([...API_HOSTILE, "fake-access-0"]);
		spyOnConsole(seen.lines);
		const hostile = API_HOSTILE.join(" ");
		const create = sweepFetch(seen, {
			knownAccessTokens: [SENTINEL_ACCESS],
			createError: { typename: hostile, message: hostile },
		});
		const target = await users.inRequest(() => seedPublishTarget(users, "x"));
		const errors: string[] = [];
		try {
			await users.inRequest(() =>
				testBufferAdapter.publish(
					sweepCtx(seen, create.fetch),
					bufferPublishInput("refused", {
						channel: target.channel,
						video: fakeVideoSource(undefined, {
							publicUrl: async () => SENTINEL_LINK,
						}),
					}),
					{ ...target.cred, secret: SIGNED_IN },
				),
			);
		} catch (error) {
			errors.push(errorText(error));
		}
		expect(errors).toHaveLength(1);

		await users.inRequest(() =>
			insertBufferPost({
				workspaceId: target.workspaceId,
				channelId: target.channel.id,
				credentialId: target.cred.credentialId,
				bufferPostId: "sweep-post-refused",
			}),
		);
		const remove = sweepFetch(seen, {
			knownAccessTokens: ["fake-access-0"],
			deleteError: { typename: hostile, message: hostile },
		});
		await cleanupBufferPosts(target.workspaceId, {
			env: sweepEnv,
			fetch: remove.fetch,
		});
		expect(
			remove.fake.calls.filter((call) => call.operation === "DeletePost"),
		).toHaveLength(1);
		expect(
			seen.lines.some((line) => line.includes("buffer_post_delete_failed")),
		).toBe(true);
		expectNoSecret(seen, errors);
	});

	it("shows the check fails when a secret is in a line or an error", () => {
		const seen = newSeen([SENTINEL_ACCESS, SENTINEL_LINK]);
		expect(leaksOf(seen, [])).toEqual([]);
		seen.lines.push(`buffer_post_created ${SENTINEL_ACCESS}`);
		expect(leaksOf(seen, [])).toEqual([SENTINEL_ACCESS]);
		const clean = newSeen([SENTINEL_LINK]);
		expect(leaksOf(clean, [`Error refused ${SENTINEL_LINK}`])).toEqual([
			SENTINEL_LINK,
		]);
	});
});
