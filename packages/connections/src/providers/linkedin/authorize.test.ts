import { describe, expect, it } from "vitest";
import {
	isTypedError,
	PermanentError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import { linkedinAdapter } from "./adapter";
import {
	createFakeLinkedin,
	FAKE_CLIENT_SECRET,
	FAKE_EXPIRES_IN,
	FAKE_MEMBER_1,
	type FakeLinkedinOptions,
} from "./fake-linkedin";
import { secondsUntilMidnightUtc } from "./http";
import { linkedinCred, linkedinCtx, linkedinEnv } from "./test-support";
import { authorUrn } from "./urn";

const REDIRECT = "https://app.example/connect/linkedin/callback";
const NOW = new Date("2026-12-15T10:00:00.000Z");
const STATE = "state-1";

function ctxFor(options: FakeLinkedinOptions = {}, env: Partial<Env> = {}) {
	const linkedin = createFakeLinkedin(options);
	return {
		linkedin,
		ctx: linkedinCtx({
			fetch: linkedin.fetch,
			now: () => NOW,
			env: { ...linkedinEnv, ...env } as Env,
		}),
	};
}

async function complete(
	options: FakeLinkedinOptions = {},
	overrides: { state?: string | null; pending?: unknown } = {},
) {
	const { linkedin, ctx } = ctxFor(options);
	const params = linkedin.approve(FAKE_MEMBER_1);
	if (overrides.state !== null) params.set("state", overrides.state ?? STATE);
	return {
		linkedin,
		result: await linkedinAdapter.completeAuthorization(ctx, {
			redirectUri: REDIRECT,
			params,
			pending: "pending" in overrides ? overrides.pending : { state: STATE },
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
	it("builds the LinkedIn URL with the fixed parameters and no PKCE", async () => {
		const { ctx, linkedin } = ctxFor();
		const begun = await linkedinAdapter.beginAuthorization(ctx, {
			redirectUri: REDIRECT,
			state: STATE,
			hint: "ignored@example.com",
		});
		const url = new URL(begun.url);
		expect(`${url.origin}${url.pathname}`).toBe(
			"https://www.linkedin.com/oauth/v2/authorization",
		);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			response_type: "code",
			client_id: linkedinEnv.LINKEDIN_CLIENT_ID,
			redirect_uri: REDIRECT,
			state: STATE,
			scope: "openid profile w_member_social",
		});
		expect(url.searchParams.has("code_challenge")).toBe(false);
		expect(begun.state).toBe(STATE);
		expect(begun.url).not.toContain(linkedinEnv.LINKEDIN_CLIENT_SECRET);
		expect(linkedin.calls).toEqual([]);
	});

	it("refuses to start when the client id or secret is missing", async () => {
		const { ctx } = ctxFor({}, { LINKEDIN_CLIENT_SECRET: "" });
		const error = await failureOf(() =>
			linkedinAdapter.beginAuthorization(ctx, {
				redirectUri: REDIRECT,
				state: "s",
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
	});
});

describe("completeAuthorization", () => {
	it("returns a credential for sub with a 60-day access token and no refresh", async () => {
		const { result, linkedin } = await complete();
		const { credential } = result;
		expect(credential.externalAccountId).toBe(FAKE_MEMBER_1.sub);
		expect(linkedinAdapter.secretSchema.parse(credential.secret)).toEqual({
			accessToken: "fake-access-token-2",
		});
		expect(credential.accessExpiresAt).toEqual(
			new Date(NOW.getTime() + FAKE_EXPIRES_IN * 1000),
		);
		expect(FAKE_EXPIRES_IN).toBeGreaterThan(59 * 24 * 3600);
		expect(credential.refreshExpiresAt).toBeNull();
		expect(credential.scopes).toEqual(["openid", "profile", "w_member_social"]);
		const token = linkedin.calls.find((call) => call.method === "POST");
		expect(token?.url).toBe("https://www.linkedin.com/oauth/v2/accessToken");
		expect(token?.body?.get("redirect_uri")).toBe(REDIRECT);
		expect(token?.body?.get("client_secret")).toBe(FAKE_CLIENT_SECRET);
		expect(token?.body?.get("grant_type")).toBe("authorization_code");
		const info = linkedin.calls.find((call) => call.method === "GET");
		expect(info?.url).toBe("https://api.linkedin.com/v2/userinfo");
		expect(info?.authorization).toBe("Bearer fake-access-token-2");
		expect(linkedin.calls.map((call) => call.redirect)).toEqual([
			"manual",
			"manual",
		]);
	});

	it("uses the requested scopes when the token answer names none", async () => {
		const { result } = await complete({ scope: null });
		expect(result.credential.scopes).toEqual([
			"openid",
			"profile",
			"w_member_social",
		]);
	});

	it("refuses a token without the posting scope before any userinfo call", async () => {
		const { ctx, linkedin } = ctxFor({ scope: "openid,profile" });
		const error = await failureOf(() =>
			linkedinAdapter.completeAuthorization(ctx, {
				redirectUri: REDIRECT,
				params: new URLSearchParams({
					...Object.fromEntries(linkedin.approve(FAKE_MEMBER_1)),
					state: STATE,
				}),
				pending: { state: STATE },
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect(linkedin.calls.filter((call) => call.method === "GET")).toEqual([]);
	});

	it("a denied sign-in throws a typed error with no token and calls LinkedIn never", async () => {
		const { ctx, linkedin } = ctxFor();
		for (const code of ["user_cancelled_login", "access_denied"]) {
			const error = await failureOf(() =>
				linkedinAdapter.completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params: new URLSearchParams({ error: code, state: STATE }),
					pending: { state: STATE },
				}),
			);
			expect(isTypedError(error)).toBe(true);
			expect(error).toBeInstanceOf(PermanentError);
		}
		expect(linkedin.calls).toEqual([]);
	});

	it("a wrong, missing or unknown state throws a typed error and calls LinkedIn never", async () => {
		for (const overrides of [
			{ state: "other-state" },
			{ state: null },
			{ pending: null },
			{ pending: {} },
		]) {
			const { ctx, linkedin } = ctxFor();
			const params = linkedin.approve(FAKE_MEMBER_1);
			if (overrides.state !== null) {
				params.set("state", overrides.state ?? STATE);
			}
			const error = await failureOf(() =>
				linkedinAdapter.completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params,
					pending:
						"pending" in overrides ? overrides.pending : { state: STATE },
				}),
			);
			expect(error).toBeInstanceOf(PermanentError);
			expect(String((error as Error).message)).not.toContain("fake-code");
			expect(linkedin.calls).toEqual([]);
		}
	});

	it("refuses a callback without a code or with an oversized code", async () => {
		const { ctx } = ctxFor();
		for (const params of [
			new URLSearchParams({ state: STATE }),
			new URLSearchParams({ state: STATE, code: "x".repeat(2049) }),
		]) {
			const error = await failureOf(() =>
				linkedinAdapter.completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params,
					pending: { state: STATE },
				}),
			);
			expect(error).toBeInstanceOf(PermanentError);
		}
	});

	it("a rejected code is a PermanentError that holds neither the code nor the secret", async () => {
		const { ctx } = ctxFor();
		const error = await failureOf(() =>
			linkedinAdapter.completeAuthorization(ctx, {
				redirectUri: REDIRECT,
				params: new URLSearchParams({ code: "bad-code", state: STATE }),
				pending: { state: STATE },
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		const text = JSON.stringify(error, Object.getOwnPropertyNames(error));
		expect(text).not.toContain("bad-code");
		expect(text).not.toContain(FAKE_CLIENT_SECRET);
	});

	it("maps token failures: 429 waits until midnight UTC, 5xx retries, 401 is permanent while connecting", async () => {
		const cases: [number, unknown][] = [
			[429, RetryableError],
			[503, RetryableError],
			[401, PermanentError],
			[400, PermanentError],
		];
		for (const [status, type] of cases) {
			const { ctx, linkedin } = ctxFor({ tokenFailure: { status } });
			const error = await failureOf(() =>
				linkedinAdapter.completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params: new URLSearchParams({
						...Object.fromEntries(linkedin.approve(FAKE_MEMBER_1)),
						state: STATE,
					}),
					pending: { state: STATE },
				}),
			);
			expect(error).toBeInstanceOf(type);
			if (status === 429) {
				expect((error as RetryableError).retryAfterSeconds).toBe(14 * 3600);
			}
		}
	});

	it("a userinfo failure while connecting stores nothing and is not a reconnect", async () => {
		const { ctx, linkedin } = ctxFor({ userinfoFailure: { status: 401 } });
		const error = await failureOf(() =>
			linkedinAdapter.completeAuthorization(ctx, {
				redirectUri: REDIRECT,
				params: new URLSearchParams({
					...Object.fromEntries(linkedin.approve(FAKE_MEMBER_1)),
					state: STATE,
				}),
				pending: { state: STATE },
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect(error).not.toBeInstanceOf(ReconnectNeededError);
	});

	it("refuses a redirect from userinfo and a token over 1,000 characters", async () => {
		const redirected = ctxFor({ userinfoRedirect: true });
		const redirectError = await failureOf(() =>
			linkedinAdapter.completeAuthorization(redirected.ctx, {
				redirectUri: REDIRECT,
				params: new URLSearchParams({
					...Object.fromEntries(redirected.linkedin.approve(FAKE_MEMBER_1)),
					state: STATE,
				}),
				pending: { state: STATE },
			}),
		);
		expect(redirectError).toBeInstanceOf(PermanentError);
		const long = await failureOf(() =>
			linkedinAdapter.completeAuthorization(
				linkedinCtx({
					env: linkedinEnv,
					fetch: (async () =>
						Response.json({
							access_token: "a".repeat(1001),
							expires_in: 100,
						})) as unknown as typeof fetch,
				}),
				{
					redirectUri: REDIRECT,
					params: new URLSearchParams({ code: "c", state: STATE }),
					pending: { state: STATE },
				},
			),
		);
		expect(long).toBeInstanceOf(PermanentError);
	});
});

describe("listAccounts", () => {
	it("returns the one profile named from userinfo", async () => {
		const { ctx } = ctxFor({ otherTokens: FAKE_MEMBER_1 });
		const accounts = await linkedinAdapter.listAccounts(
			ctx,
			linkedinCred(),
			"linkedin",
		);
		expect(accounts).toEqual([
			{
				platform: "linkedin",
				externalAccountId: FAKE_MEMBER_1.sub,
				vendorChannelId: FAKE_MEMBER_1.sub,
				handle: FAKE_MEMBER_1.name,
				displayName: FAKE_MEMBER_1.name,
			},
		]);
	});

	it("falls back to the member id when userinfo has no name", async () => {
		const { ctx } = ctxFor({
			otherTokens: FAKE_MEMBER_1,
			userinfoName: null,
		});
		const [account] = await linkedinAdapter.listAccounts(
			ctx,
			linkedinCred(),
			"linkedin",
		);
		expect(account?.displayName).toBe(FAKE_MEMBER_1.sub);
	});

	it("rejects a blank name", async () => {
		const { ctx } = ctxFor({ otherTokens: FAKE_MEMBER_1, userinfoName: "  " });
		const error = await failureOf(() =>
			linkedinAdapter.listAccounts(ctx, linkedinCred(), "linkedin"),
		);
		expect(error).toBeInstanceOf(PermanentError);
	});

	it("401 on a saved sign-in is ReconnectNeededError; 429 waits to midnight UTC; 403 is permanent", async () => {
		const cases: [number, unknown][] = [
			[401, ReconnectNeededError],
			[429, RetryableError],
			[500, RetryableError],
			[403, PermanentError],
		];
		for (const [status, type] of cases) {
			const { ctx } = ctxFor({ userinfoFailure: { status } });
			const error = await failureOf(() =>
				linkedinAdapter.listAccounts(ctx, linkedinCred(), "linkedin"),
			);
			expect(error).toBeInstanceOf(type);
			const text = JSON.stringify(error, Object.getOwnPropertyNames(error));
			expect(text).not.toContain(linkedinCred().secret.accessToken);
		}
	});

	it("a network failure is retryable", async () => {
		const ctx = linkedinCtx({
			fetch: (async () => {
				throw new TypeError("boom");
			}) as unknown as typeof fetch,
		});
		const error = await failureOf(() =>
			linkedinAdapter.listAccounts(ctx, linkedinCred(), "linkedin"),
		);
		expect(error).toBeInstanceOf(RetryableError);
	});
});

describe("secondsUntilMidnightUtc", () => {
	it("counts to the next 00:00 UTC and is never zero", () => {
		expect(secondsUntilMidnightUtc(new Date("2026-12-15T10:00:00Z"))).toBe(
			14 * 3600,
		);
		expect(secondsUntilMidnightUtc(new Date("2026-12-15T00:00:00Z"))).toBe(
			24 * 3600,
		);
		expect(secondsUntilMidnightUtc(new Date("2026-12-31T23:59:59.500Z"))).toBe(
			1,
		);
	});
});

describe("authorUrn", () => {
	it("builds the person URN from sub", () => {
		expect(authorUrn("abc123")).toBe("urn:li:person:abc123");
	});
});
