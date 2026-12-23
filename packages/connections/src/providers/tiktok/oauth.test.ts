import { describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import {
	createFakeTikTok,
	FAKE_CLIENT_KEY,
	FAKE_CLIENT_SECRET,
	FAKE_TIKTOK_ACCOUNT_1,
	FAKE_TIKTOK_ACCOUNT_2,
} from "./fake-tiktok";
import {
	beginAuthorization,
	completeAuthorization,
	refresh,
	revoke,
} from "./oauth";
import { tiktokCred, tiktokCtx, tiktokEnv, tiktokSecret } from "./test-support";
import {
	CREATOR_INFO_URL,
	REVOKE_URL,
	TOKEN_URL,
	USER_INFO_URL,
} from "./tiktok-api";

const REDIRECT = "https://app.example/connect/tiktok/callback";
const env = {
	...tiktokEnv,
	TIKTOK_CLIENT_KEY: FAKE_CLIENT_KEY,
	TIKTOK_CLIENT_SECRET: FAKE_CLIENT_SECRET,
};
const ctxOf = (
	fake: ReturnType<typeof createFakeTikTok>,
	overrides: Parameters<typeof tiktokCtx>[0] = {},
) => tiktokCtx({ env, fetch: fake.fetch, ...overrides });

const begin = () =>
	beginAuthorization(tiktokCtx({ env }), {
		redirectUri: REDIRECT,
		state: "state-1",
	});

describe("beginAuthorization", () => {
	it("builds the TikTok authorize URL with the client key and the four scopes, and no PKCE", async () => {
		const started = await begin();
		const url = new URL(started.url);
		expect(`${url.origin}${url.pathname}`).toBe(
			"https://www.tiktok.com/v2/auth/authorize/",
		);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			client_key: FAKE_CLIENT_KEY,
			response_type: "code",
			scope: "user.info.basic,user.info.stats,video.publish,video.list",
			redirect_uri: REDIRECT,
			state: "state-1",
		});
		expect(url.searchParams.has("code_challenge")).toBe(false);
		expect(started.state).toBe("state-1");
	});

	it("fails when the app keys are not set", async () => {
		await expect(
			beginAuthorization(
				tiktokCtx({
					env: {
						...tiktokEnv,
						TIKTOK_CLIENT_KEY: "",
						TIKTOK_CLIENT_SECRET: "",
					},
				}),
				{ redirectUri: REDIRECT, state: "s" },
			),
		).rejects.toBeInstanceOf(PermanentError);
	});
});

describe("completeAuthorization", () => {
	async function signIn(
		fake: ReturnType<typeof createFakeTikTok>,
		params?: URLSearchParams,
		overrides: Parameters<typeof tiktokCtx>[0] = {},
	) {
		const started = await begin();
		return completeAuthorization(ctxOf(fake, overrides), {
			redirectUri: REDIRECT,
			params: params ?? fake.approve(FAKE_TIKTOK_ACCOUNT_1),
			pending: started.pending,
		});
	}

	it("sends the form with the key, secret and redirect URI, asks only for open_id and display_name, and takes the username from creator info", async () => {
		const fake = createFakeTikTok();
		const done = await signIn(fake);
		const [token, info, creator] = fake.calls;
		expect(fake.calls).toHaveLength(3);
		expect(token).toMatchObject({ url: TOKEN_URL, method: "POST" });
		expect(token?.body?.get("client_key")).toBe(FAKE_CLIENT_KEY);
		expect(token?.body?.get("client_secret")).toBe(FAKE_CLIENT_SECRET);
		expect(token?.body?.get("grant_type")).toBe("authorization_code");
		expect(token?.body?.get("redirect_uri")).toBe(REDIRECT);
		expect(token?.body?.has("code_verifier")).toBe(false);
		expect(info).toMatchObject({
			url: USER_INFO_URL,
			search: "fields=open_id,display_name",
		});
		expect(info?.authorization).toMatch(/^Bearer fake-access-token-/);
		expect(creator).toMatchObject({ url: CREATOR_INFO_URL, method: "POST" });
		expect(done.credential).toMatchObject({
			externalAccountId: FAKE_TIKTOK_ACCOUNT_1.openId,
			secret: {
				openId: FAKE_TIKTOK_ACCOUNT_1.openId,
				username: "firstcreator",
				displayName: "First Creator",
			},
			scopes: [
				"user.info.basic",
				"user.info.stats",
				"video.publish",
				"video.list",
			],
		});
		expect(done.credential.secret.refreshToken).toMatch(/^fake-refresh-token-/);
	});

	it("sets the access expiry two hours and the refresh expiry 180 days from now", async () => {
		const fake = createFakeTikTok();
		const now = new Date("2026-12-01T10:00:00Z");
		const done = await signIn(fake, fake.approve(FAKE_TIKTOK_ACCOUNT_2), {
			now: () => now,
		});
		expect(done.credential.accessExpiresAt?.toISOString()).toBe(
			"2026-12-01T12:00:00.000Z",
		);
		expect(done.credential.refreshExpiresAt?.toISOString()).toBe(
			"2027-05-30T10:00:00.000Z",
		);
		expect(done.credential.externalAccountId).toBe(
			FAKE_TIKTOK_ACCOUNT_2.openId,
		);
	});

	it("connects with @display_name and logs tiktok_username_unavailable when creator info fails but the token is fine", async () => {
		const logs: string[] = [];
		for (const failure of [
			{ status: 500 },
			{ status: 403, code: "spam_risk_user_banned_from_posting" },
			{ status: 429 },
		]) {
			const fake = createFakeTikTok({ creatorInfoFailure: failure });
			const done = await signIn(fake, undefined, {
				log: (message) => logs.push(message),
			});
			expect(done.credential.secret.username).toBe("First Creator");
		}
		expect(logs).toEqual([
			"tiktok_username_unavailable",
			"tiktok_username_unavailable",
			"tiktok_username_unavailable",
		]);
	});

	it("fails the connect when creator info says the token is invalid", async () => {
		const fake = createFakeTikTok({
			creatorInfoFailure: { status: 401, code: "access_token_invalid" },
		});
		await expect(signIn(fake)).rejects.toBeInstanceOf(PermanentError);
	});

	it("fails with 'TikTok sign-in was not completed.' for access_denied and for no code, with no call", async () => {
		const fake = createFakeTikTok();
		for (const params of [
			new URLSearchParams({ error: "access_denied" }),
			new URLSearchParams({ state: "s" }),
			new URLSearchParams({ code: "" }),
			new URLSearchParams({ code: "x".repeat(3000) }),
		]) {
			await expect(signIn(fake, params)).rejects.toMatchObject({
				userMessage: "TikTok sign-in was not completed.",
			});
		}
		expect(fake.calls).toEqual([]);
	});

	it("maps a refused code and a failed user info to typed errors", async () => {
		await expect(
			signIn(createFakeTikTok(), new URLSearchParams({ code: "unknown-code" })),
		).rejects.toBeInstanceOf(PermanentError);
		await expect(
			signIn(createFakeTikTok({ userInfoStatus: 401 })),
		).rejects.toBeInstanceOf(PermanentError);
		await expect(
			signIn(createFakeTikTok({ userInfoStatus: 503 })),
		).rejects.toBeInstanceOf(RetryableError);
		await expect(
			signIn(createFakeTikTok({ userInfoRedirect: true })),
		).rejects.toBeInstanceOf(PermanentError);
	});

	it("never puts the code, token or secret in an error", async () => {
		const fake = createFakeTikTok({
			tokenFailure: { status: 400, error: "bad" },
		});
		const params = fake.approve(FAKE_TIKTOK_ACCOUNT_1);
		const error = await signIn(fake, params).then(
			() => {
				throw new Error("expected the sign-in to fail");
			},
			(caught: PermanentError) => caught,
		);
		const text = `${error.message} ${error.userMessage}`;
		for (const secret of [params.get("code") ?? "", FAKE_CLIENT_SECRET]) {
			expect(text).not.toContain(secret);
		}
	});
});

describe("refresh", () => {
	const known = (options = {}) =>
		createFakeTikTok({
			refreshTokens: { [tiktokSecret().refreshToken]: FAKE_TIKTOK_ACCOUNT_1 },
			...options,
		});

	it("stores a new refresh token every time and the old one stops working", async () => {
		const fake = known();
		const cred = tiktokCred();
		const first = await refresh(ctxOf(fake), cred);
		expect(first.secret.refreshToken).not.toBe(tiktokSecret().refreshToken);
		expect(first.secret.accessToken).not.toBe(tiktokSecret().accessToken);
		expect(first.secret.username).toBe("firstcreator");
		const second = await refresh(ctxOf(fake), {
			...cred,
			secret: first.secret,
			refreshExpiresAt: first.refreshExpiresAt,
		});
		expect(second.secret.refreshToken).not.toBe(first.secret.refreshToken);
		expect(fake.liveRefreshTokens()).toEqual([second.secret.refreshToken]);
		expect(fake.calls[0]?.body?.get("grant_type")).toBe("refresh_token");
		expect(fake.calls[0]?.body?.get("client_key")).toBe(FAKE_CLIENT_KEY);
		expect(fake.calls[0]?.body?.get("client_secret")).toBe(FAKE_CLIENT_SECRET);
		expect(fake.calls.map((call) => call.url)).toEqual([TOKEN_URL, TOKEN_URL]);
	});

	it("never moves the refresh end later than the first value", async () => {
		const first = new Date("2027-05-30T10:00:00Z");
		const fake = known();
		const later = await refresh(
			ctxOf(fake, { now: () => new Date("2027-01-01T00:00:00Z") }),
			tiktokCred({ refreshExpiresAt: first }),
		);
		expect(later.refreshExpiresAt).toEqual(first);
		const sooner = known({ refreshExpiresIn: 3600 });
		const clipped = await refresh(
			ctxOf(sooner, { now: () => new Date("2027-05-30T09:00:00Z") }),
			tiktokCred({ refreshExpiresAt: first }),
		);
		expect(clipped.refreshExpiresAt?.toISOString()).toBe(
			"2027-05-30T10:00:00.000Z",
		);
		const shorter = known({ refreshExpiresIn: 600 });
		const earlier = await refresh(
			ctxOf(shorter, { now: () => new Date("2027-05-30T09:00:00Z") }),
			tiktokCred({ refreshExpiresAt: first }),
		);
		expect(earlier.refreshExpiresAt?.toISOString()).toBe(
			"2027-05-30T09:10:00.000Z",
		);
		const none = await refresh(
			ctxOf(known(), { now: () => new Date("2027-01-01T00:00:00Z") }),
			tiktokCred({ refreshExpiresAt: null }),
		);
		expect(none.refreshExpiresAt?.toISOString()).toBe(
			"2027-06-30T00:00:00.000Z",
		);
	});

	it("maps a reused refresh token (400 invalid_grant) to reconnect", async () => {
		const fake = known();
		await refresh(ctxOf(fake), tiktokCred());
		await expect(refresh(ctxOf(fake), tiktokCred())).rejects.toBeInstanceOf(
			ReconnectNeededError,
		);
	});

	it("maps other 400s to permanent, 401 to reconnect and 5xx to retryable", async () => {
		await expect(
			refresh(
				ctxOf(
					createFakeTikTok({
						tokenFailure: { status: 400, error: "invalid_request" },
					}),
				),
				tiktokCred(),
			),
		).rejects.toBeInstanceOf(PermanentError);
		await expect(
			refresh(
				ctxOf(createFakeTikTok({ tokenFailure: { status: 401 } })),
				tiktokCred(),
			),
		).rejects.toBeInstanceOf(ReconnectNeededError);
		await expect(
			refresh(
				ctxOf(createFakeTikTok({ tokenFailure: { status: 503 } })),
				tiktokCred(),
			),
		).rejects.toBeInstanceOf(RetryableError);
	});
});

describe("revoke", () => {
	const known = (options = {}) =>
		createFakeTikTok({
			otherTokens: FAKE_TIKTOK_ACCOUNT_1,
			...options,
		});

	it("posts the client key, the client secret and the token", async () => {
		const fake = known();
		await revoke(ctxOf(fake), tiktokCred());
		expect(fake.calls).toHaveLength(1);
		expect(fake.calls[0]).toMatchObject({ url: REVOKE_URL, method: "POST" });
		expect(Object.fromEntries(fake.calls[0]?.body ?? [])).toEqual({
			client_key: FAKE_CLIENT_KEY,
			client_secret: FAKE_CLIENT_SECRET,
			token: tiktokSecret().accessToken,
		});
	});

	it("counts a token TikTok no longer accepts as done", async () => {
		for (const revokeFailure of [
			{ status: 400, error: "invalid_token" },
			{ status: 400, error: "invalid_grant" },
		]) {
			await expect(
				revoke(ctxOf(known({ revokeFailure })), tiktokCred()),
			).resolves.toBeUndefined();
		}
	});

	it("maps a refusal, a server error and a lost answer", async () => {
		await expect(
			revoke(
				ctxOf(
					known({ revokeFailure: { status: 400, error: "invalid_request" } }),
				),
				tiktokCred(),
			),
		).rejects.toBeInstanceOf(PermanentError);
		await expect(
			revoke(ctxOf(known({ revokeFailure: { status: 500 } })), tiktokCred()),
		).rejects.toBeInstanceOf(RetryableError);
		await expect(
			revoke(
				tiktokCtx({
					env,
					fetch: (async () => {
						throw new TypeError("fetch failed");
					}) as typeof fetch,
				}),
				tiktokCred(),
			),
		).rejects.toBeInstanceOf(UnknownOutcomeError);
	});
});
