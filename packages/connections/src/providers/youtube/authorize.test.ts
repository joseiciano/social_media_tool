import { describe, expect, it } from "vitest";
import {
	isTypedError,
	PermanentError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import { youtubeAdapter } from "./adapter";
import {
	BOTH_SCOPES,
	createFakeGoogle,
	FAKE_CHANNEL_1,
	FAKE_CHANNEL_2,
	type FakeGoogleOptions,
} from "./fake-google";
import { youtubeCred, youtubeCtx, youtubeEnv } from "./test-support";

const REDIRECT = "https://app.example/connect/youtube/callback";
const NOW = new Date("2026-12-15T10:00:00.000Z");

function ctxFor(options: FakeGoogleOptions = {}, env: Partial<Env> = {}) {
	const google = createFakeGoogle(options);
	return {
		google,
		ctx: youtubeCtx({
			fetch: google.fetch,
			now: () => NOW,
			env: { ...youtubeEnv, ...env } as Env,
		}),
	};
}

async function complete(
	options: FakeGoogleOptions,
	channel = FAKE_CHANNEL_1,
	env: Partial<Env> = {},
) {
	const { google, ctx } = ctxFor(options, env);
	const params = google.approve(channel);
	return {
		google,
		result: await youtubeAdapter.completeAuthorization(ctx, {
			redirectUri: REDIRECT,
			params,
			pending: {},
		}),
	};
}

async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
	try {
		await run();
	} catch (error) {
		return error;
	}
	return undefined;
}

describe("beginAuthorization", () => {
	it("builds the Google URL with the fixed parameters and no PKCE", async () => {
		const { ctx } = ctxFor();
		const begun = await youtubeAdapter.beginAuthorization(ctx, {
			redirectUri: REDIRECT,
			state: "state-1",
			hint: "ignored@example.com",
		});
		const url = new URL(begun.url);
		expect(`${url.origin}${url.pathname}`).toBe(
			"https://accounts.google.com/o/oauth2/v2/auth",
		);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			client_id: youtubeEnv.YOUTUBE_CLIENT_ID,
			redirect_uri: REDIRECT,
			response_type: "code",
			scope: BOTH_SCOPES,
			access_type: "offline",
			prompt: "select_account consent",
			include_granted_scopes: "true",
			state: "state-1",
		});
		expect(url.searchParams.has("code_challenge")).toBe(false);
		expect(begun.state).toBe("state-1");
		expect(begun.pending).toEqual({});
		expect(begun.url).not.toContain(youtubeEnv.YOUTUBE_CLIENT_SECRET);
	});

	it("makes no network call", async () => {
		const { ctx, google } = ctxFor();
		await youtubeAdapter.beginAuthorization(ctx, {
			redirectUri: REDIRECT,
			state: "s",
		});
		expect(google.calls).toEqual([]);
	});

	it("refuses to start when the client id or secret is missing", async () => {
		const { ctx } = ctxFor({}, { YOUTUBE_CLIENT_ID: "" });
		const error = await failureOf(() =>
			youtubeAdapter.beginAuthorization(ctx, {
				redirectUri: REDIRECT,
				state: "s",
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
	});
});

describe("completeAuthorization", () => {
	it("returns a credential keyed by the channel id, with a secret that parses", async () => {
		const { result, google } = await complete({});
		const { credential } = result;
		expect(credential.externalAccountId).toBe(FAKE_CHANNEL_1.id);
		expect(youtubeAdapter.secretSchema.parse(credential.secret)).toEqual({
			accessToken: "fake-access-token-2",
			refreshToken: "fake-refresh-token-2",
			channelId: FAKE_CHANNEL_1.id,
		});
		expect(credential.accessExpiresAt).toEqual(
			new Date(NOW.getTime() + 3_599_000),
		);
		expect(credential.refreshExpiresAt).toBeNull();
		expect([...credential.scopes].sort()).toEqual(
			BOTH_SCOPES.split(" ").sort(),
		);
		const token = google.calls.find((call) => call.method === "POST");
		expect(token?.body?.get("redirect_uri")).toBe(REDIRECT);
		expect(token?.body?.get("client_secret")).toBe(
			youtubeEnv.YOUTUBE_CLIENT_SECRET,
		);
		const channels = google.calls.find((call) => call.method === "GET");
		expect(new URL(channels?.url ?? "").searchParams.get("mine")).toBe("true");
		expect(channels?.authorization).toBe("Bearer fake-access-token-2");
	});

	it("sets the refresh expiry to 7 days later with YOUTUBE_OAUTH_TESTING=1", async () => {
		const { result } = await complete({}, FAKE_CHANNEL_1, {
			YOUTUBE_OAUTH_TESTING: "1",
		} as Partial<Env>);
		expect(result.credential.refreshExpiresAt).toEqual(
			new Date(NOW.getTime() + 7 * 24 * 3_600_000),
		);
	});

	it("leaves the refresh expiry empty for any other value", async () => {
		const { result } = await complete({}, FAKE_CHANNEL_1, {
			YOUTUBE_OAUTH_TESTING: "0",
		} as Partial<Env>);
		expect(result.credential.refreshExpiresAt).toBeNull();
	});

	it.each([
		["only the upload scope", "https://www.googleapis.com/auth/youtube.upload"],
		[
			"only the readonly scope",
			"https://www.googleapis.com/auth/youtube.readonly",
		],
		["no scope", ""],
		["other scopes", "openid email"],
	])(
		"throws the scope sentence when the token has %s, and asks Google for no channel",
		async (_name, scope) => {
			const { ctx, google } = ctxFor({ scope });
			const error = await failureOf(() =>
				youtubeAdapter.completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params: google.approve(FAKE_CHANNEL_1),
					pending: {},
				}),
			);
			expect(error).toBeInstanceOf(PermanentError);
			expect((error as PermanentError).userMessage).toBe(
				"Allow both YouTube permissions (upload and view) to connect this channel.",
			);
			expect(google.calls.filter((call) => call.method === "GET")).toEqual([]);
		},
	);

	it("accepts extra scopes granted earlier (include_granted_scopes)", async () => {
		const { result } = await complete({ scope: `openid ${BOTH_SCOPES}` });
		expect(result.credential.scopes).toHaveLength(3);
	});

	it("throws a typed error on access_denied and on any other error, with no token or code in the message", async () => {
		const { ctx } = ctxFor();
		for (const code of ["access_denied", "server_error"]) {
			const error = await failureOf(() =>
				youtubeAdapter.completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params: new URLSearchParams({ error: code, code: "secret-code-1" }),
					pending: {},
				}),
			);
			expect(isTypedError(error)).toBe(true);
			expect(error).toBeInstanceOf(PermanentError);
			expect((error as Error).message).not.toContain("secret-code-1");
			expect((error as PermanentError).userMessage).not.toContain(
				"secret-code-1",
			);
		}
	});

	it("throws when there is no code, or a code that is too long, without a call", async () => {
		const { ctx, google } = ctxFor();
		for (const params of [
			new URLSearchParams(),
			new URLSearchParams({ code: "x".repeat(2049) }),
		]) {
			const error = await failureOf(() =>
				youtubeAdapter.completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params,
					pending: {},
				}),
			);
			expect(error).toBeInstanceOf(PermanentError);
		}
		expect(google.calls).toEqual([]);
	});

	it("throws when Google gives no refresh token", async () => {
		const { ctx, google } = ctxFor({ noRefreshToken: true });
		const error = await failureOf(() =>
			youtubeAdapter.completeAuthorization(ctx, {
				redirectUri: REDIRECT,
				params: google.approve(FAKE_CHANNEL_1),
				pending: {},
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
	});

	it("throws a permanent error for a code Google refuses (invalid_grant), and never repeats the code", async () => {
		const { ctx } = ctxFor();
		const error = await failureOf(() =>
			youtubeAdapter.completeAuthorization(ctx, {
				redirectUri: REDIRECT,
				params: new URLSearchParams({ code: "spent-code-xyz" }),
				pending: {},
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as Error).message).not.toContain("spent-code-xyz");
	});

	it.each([
		[429, RetryableError],
		[503, RetryableError],
		[401, PermanentError],
		[400, PermanentError],
	])(
		"maps a token answer of %i to the right typed error",
		async (status, type) => {
			const { ctx, google } = ctxFor({ tokenFailure: { status } });
			const error = await failureOf(() =>
				youtubeAdapter.completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params: google.approve(FAKE_CHANNEL_1),
					pending: {},
				}),
			);
			expect(error).toBeInstanceOf(type);
		},
	);

	it("maps a network failure on the token call to RetryableError", async () => {
		const ctx = youtubeCtx({
			fetch: (async () => {
				throw new TypeError("fetch failed");
			}) as typeof fetch,
		});
		const error = await failureOf(() =>
			youtubeAdapter.completeAuthorization(ctx, {
				redirectUri: REDIRECT,
				params: new URLSearchParams({ code: "c" }),
				pending: {},
			}),
		);
		expect(error).toBeInstanceOf(RetryableError);
	});

	it("fails with a sentence when the Google account has no channel", async () => {
		const { ctx, google } = ctxFor({ noChannels: true });
		const error = await failureOf(() =>
			youtubeAdapter.completeAuthorization(ctx, {
				redirectUri: REDIRECT,
				params: google.approve(FAKE_CHANNEL_1),
				pending: {},
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toContain(
			"no YouTube channel",
		);
	});

	it("never follows a redirect from Google", async () => {
		const { ctx, google } = ctxFor({ channelsRedirect: true });
		const error = await failureOf(() =>
			youtubeAdapter.completeAuthorization(ctx, {
				redirectUri: REDIRECT,
				params: google.approve(FAKE_CHANNEL_1),
				pending: {},
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect(google.calls.map((call) => new URL(call.url).host)).toEqual([
			"oauth2.googleapis.com",
			"www.googleapis.com",
		]);
	});

	it("sends every call over https to a Google host with redirects set to manual", async () => {
		const seen: Request[] = [];
		const google = createFakeGoogle();
		const ctx = youtubeCtx({
			fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
				const request = new Request(input, init);
				seen.push(request);
				return google.fetch(request);
			}) as typeof fetch,
		});
		await youtubeAdapter.completeAuthorization(ctx, {
			redirectUri: REDIRECT,
			params: google.approve(FAKE_CHANNEL_1),
			pending: {},
		});
		expect(seen).toHaveLength(2);
		for (const request of seen) {
			expect(new URL(request.url).protocol).toBe("https:");
			expect(request.redirect).toBe("manual");
		}
	});
});

describe("listAccounts", () => {
	async function connected(
		channel = FAKE_CHANNEL_1,
		options: FakeGoogleOptions = {},
	) {
		const { ctx, google } = ctxFor(options);
		const { credential } = await youtubeAdapter.completeAuthorization(ctx, {
			redirectUri: REDIRECT,
			params: google.approve(channel),
			pending: {},
		});
		return {
			ctx,
			cred: youtubeCred({
				externalAccountId: credential.externalAccountId,
				secret: credential.secret,
			}),
		};
	}

	it("returns the channel with its custom URL as the handle", async () => {
		const { ctx, cred } = await connected(FAKE_CHANNEL_1);
		expect(await youtubeAdapter.listAccounts(ctx, cred, "youtube")).toEqual([
			{
				platform: "youtube",
				externalAccountId: FAKE_CHANNEL_1.id,
				vendorChannelId: FAKE_CHANNEL_1.id,
				handle: "@firstchannel",
				displayName: "First Channel",
			},
		]);
	});

	it("falls back to the title as the handle when there is no custom URL", async () => {
		const { ctx, cred } = await connected(FAKE_CHANNEL_2);
		const [account] = await youtubeAdapter.listAccounts(ctx, cred, "youtube");
		expect(account).toMatchObject({
			externalAccountId: FAKE_CHANNEL_2.id,
			handle: "Second Channel",
			displayName: "Second Channel",
		});
	});

	it("falls back to the channel id when title and custom URL are blank", async () => {
		const blank = { id: "UC-blank-0001", title: "  ", customUrl: " " };
		const { ctx, cred } = await connected(blank);
		const [account] = await youtubeAdapter.listAccounts(ctx, cred, "youtube");
		expect(account).toMatchObject({
			handle: "UC-blank-0001",
			displayName: "UC-blank-0001",
		});
	});

	it("maps a 401 to ReconnectNeededError and a 403 forbidden to ReconnectNeededError", async () => {
		for (const failure of [
			{ status: 401 },
			{ status: 403, reason: "forbidden" },
			{ status: 403, reason: "insufficientPermissions" },
		]) {
			const { ctx } = ctxFor({ channelsFailure: failure });
			const error = await failureOf(() =>
				youtubeAdapter.listAccounts(ctx, youtubeCred(), "youtube"),
			);
			expect(error).toBeInstanceOf(ReconnectNeededError);
		}
	});

	it("maps a quota 403 to RetryableError and a 400 to PermanentError", async () => {
		const quota = ctxFor({
			channelsFailure: { status: 403, reason: "quotaExceeded" },
		});
		expect(
			await failureOf(() =>
				youtubeAdapter.listAccounts(quota.ctx, youtubeCred(), "youtube"),
			),
		).toBeInstanceOf(RetryableError);
		const bad = ctxFor({ channelsFailure: { status: 400 } });
		expect(
			await failureOf(() =>
				youtubeAdapter.listAccounts(bad.ctx, youtubeCred(), "youtube"),
			),
		).toBeInstanceOf(PermanentError);
	});

	it("throws PermanentError for an answer that does not parse", async () => {
		const ctx = youtubeCtx({
			fetch: (async () =>
				Response.json({ items: [{ id: 5 }] })) as typeof fetch,
		});
		expect(
			await failureOf(() =>
				youtubeAdapter.listAccounts(ctx, youtubeCred(), "youtube"),
			),
		).toBeInstanceOf(PermanentError);
		const notJson = youtubeCtx({
			fetch: (async () => new Response("<html>")) as typeof fetch,
		});
		expect(
			await failureOf(() =>
				youtubeAdapter.listAccounts(notJson, youtubeCred(), "youtube"),
			),
		).toBeInstanceOf(PermanentError);
	});
});
