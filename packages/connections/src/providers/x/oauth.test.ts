import { describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import {
	createFakeX,
	FAKE_CLIENT_ID,
	FAKE_CLIENT_SECRET,
	FAKE_X_ACCOUNT_1,
	FAKE_X_ACCOUNT_2,
} from "./fake-x";
import {
	beginAuthorization,
	challengeOf,
	completeAuthorization,
	refresh,
	revoke,
} from "./oauth";
import { xCred, xCtx, xEnv, xSecret } from "./test-support";
import { REVOKE_URL, TOKEN_URL, USERS_ME_URL } from "./x-api";

const REDIRECT = "https://app.example/connect/x/callback";
const BASIC = `Basic ${btoa(`${FAKE_CLIENT_ID}:${FAKE_CLIENT_SECRET}`)}`;
const env = {
	...xEnv,
	X_CLIENT_ID: FAKE_CLIENT_ID,
	X_CLIENT_SECRET: FAKE_CLIENT_SECRET,
};
const ctxOf = (fake: ReturnType<typeof createFakeX>) =>
	xCtx({ env, fetch: fake.fetch });

async function begin() {
	const started = await beginAuthorization(xCtx({ env }), {
		redirectUri: REDIRECT,
		state: "state-1",
	});
	return started;
}

describe("beginAuthorization", () => {
	it("builds the X authorize URL with PKCE S256 and the five scopes", async () => {
		const started = await begin();
		const url = new URL(started.url);
		expect(`${url.origin}${url.pathname}`).toBe(
			"https://x.com/i/oauth2/authorize",
		);
		expect(Object.fromEntries(url.searchParams)).toMatchObject({
			response_type: "code",
			client_id: FAKE_CLIENT_ID,
			redirect_uri: REDIRECT,
			scope: "tweet.read tweet.write users.read media.write offline.access",
			state: "state-1",
			code_challenge_method: "S256",
		});
		expect(started.state).toBe("state-1");
	});

	it("keeps a 64-character verifier of the PKCE alphabet in pending, and the challenge is its S256 hash", async () => {
		const started = await begin();
		const { verifier } = started.pending as { verifier: string };
		expect(verifier).toMatch(/^[A-Za-z0-9\-._~]{64}$/);
		const challenge = new URL(started.url).searchParams.get("code_challenge");
		expect(challenge).toBe(await challengeOf(verifier));
		expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
		const other = await begin();
		expect((other.pending as { verifier: string }).verifier).not.toBe(verifier);
	});

	it("matches the RFC 7636 example challenge", async () => {
		expect(
			await challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
		).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
	});

	it("fails when the app keys are not set", async () => {
		await expect(
			beginAuthorization(
				xCtx({ env: { ...xEnv, X_CLIENT_ID: "", X_CLIENT_SECRET: "" } }),
				{ redirectUri: REDIRECT, state: "s" },
			),
		).rejects.toBeInstanceOf(PermanentError);
	});
});

describe("completeAuthorization", () => {
	async function signIn(
		fake: ReturnType<typeof createFakeX>,
		params?: URLSearchParams,
	) {
		const started = await begin();
		return {
			started,
			done: await completeAuthorization(ctxOf(fake), {
				redirectUri: REDIRECT,
				params: params ?? fake.approve(FAKE_X_ACCOUNT_1),
				pending: started.pending,
			}),
		};
	}

	it("sends the Basic header, the verifier and the redirect URI, then reads the account once", async () => {
		const fake = createFakeX();
		const { started, done } = await signIn(fake);
		const [token, me] = fake.calls;
		expect(fake.calls).toHaveLength(2);
		expect(token).toMatchObject({
			url: TOKEN_URL,
			method: "POST",
			authorization: BASIC,
		});
		expect(token?.body?.get("grant_type")).toBe("authorization_code");
		expect(token?.body?.get("code_verifier")).toBe(
			(started.pending as { verifier: string }).verifier,
		);
		expect(token?.body?.get("redirect_uri")).toBe(REDIRECT);
		expect(me?.url).toBe(USERS_ME_URL);
		expect(me?.authorization).toMatch(/^Bearer fake-access-token-/);
		expect(done.credential).toMatchObject({
			externalAccountId: FAKE_X_ACCOUNT_1.id,
			secret: { username: "firstaccount", name: "First Account" },
			refreshExpiresAt: null,
			scopes: [
				"tweet.read",
				"tweet.write",
				"users.read",
				"media.write",
				"offline.access",
			],
		});
		expect(done.credential.secret.refreshToken).toMatch(/^fake-refresh-token-/);
	});

	it("sets the access expiry two hours from now", async () => {
		const fake = createFakeX();
		const now = new Date("2026-12-01T10:00:00Z");
		const started = await begin();
		const done = await completeAuthorization(
			xCtx({ env, fetch: fake.fetch, now: () => now }),
			{
				redirectUri: REDIRECT,
				params: fake.approve(FAKE_X_ACCOUNT_2),
				pending: started.pending,
			},
		);
		expect(done.credential.accessExpiresAt?.toISOString()).toBe(
			"2026-12-01T12:00:00.000Z",
		);
		expect(done.credential.externalAccountId).toBe(FAKE_X_ACCOUNT_2.id);
	});

	it("connects nothing when X grants no refresh token, and says why", async () => {
		const fake = createFakeX({ noRefreshToken: true });
		await expect(signIn(fake)).rejects.toMatchObject({
			name: "PermanentError",
			userMessage: "X did not grant long-lived access. Nothing was connected.",
		});
		expect(fake.calls.map((call) => call.url)).toEqual([TOKEN_URL]);
	});

	it("fails with 'X sign-in was not completed.' for access_denied and for no code, with no call", async () => {
		const fake = createFakeX();
		const pending = (await begin()).pending;
		for (const params of [
			new URLSearchParams({ error: "access_denied" }),
			new URLSearchParams({ state: "s" }),
			new URLSearchParams({ code: "" }),
			new URLSearchParams({ code: "x".repeat(3000) }),
		]) {
			await expect(
				completeAuthorization(ctxOf(fake), {
					redirectUri: REDIRECT,
					params,
					pending,
				}),
			).rejects.toMatchObject({ userMessage: "X sign-in was not completed." });
		}
		expect(fake.calls).toEqual([]);
	});

	it("fails with no call when pending has no verifier", async () => {
		const fake = createFakeX();
		await expect(
			completeAuthorization(ctxOf(fake), {
				redirectUri: REDIRECT,
				params: fake.approve(FAKE_X_ACCOUNT_1),
				pending: { verifier: "short" },
			}),
		).rejects.toBeInstanceOf(PermanentError);
		expect(fake.calls).toEqual([]);
	});

	it("maps a refused code to a permanent error, and a failed users/me to a typed error", async () => {
		const fake = createFakeX();
		await expect(
			signIn(fake, new URLSearchParams({ code: "unknown-code" })),
		).rejects.toBeInstanceOf(PermanentError);
		const noMe = createFakeX({ usersMeStatus: 401 });
		await expect(signIn(noMe)).rejects.toBeInstanceOf(PermanentError);
		const busy = createFakeX({ usersMeStatus: 503 });
		await expect(signIn(busy)).rejects.toBeInstanceOf(RetryableError);
		const redirect = createFakeX({ usersMeRedirect: true });
		await expect(signIn(redirect)).rejects.toBeInstanceOf(PermanentError);
	});

	it("never puts the code, verifier, token or secret in an error", async () => {
		const fake = createFakeX({ tokenFailure: { status: 400, error: "bad" } });
		const params = fake.approve(FAKE_X_ACCOUNT_1);
		const started = await begin();
		const error = await completeAuthorization(ctxOf(fake), {
			redirectUri: REDIRECT,
			params,
			pending: started.pending,
		}).then(
			() => {
				throw new Error("expected the sign-in to fail");
			},
			(caught: PermanentError) => caught,
		);
		const text = `${error.message} ${error.userMessage}`;
		for (const secret of [
			params.get("code") ?? "",
			(started.pending as { verifier: string }).verifier,
			FAKE_CLIENT_SECRET,
		]) {
			expect(text).not.toContain(secret);
		}
	});
});

describe("refresh", () => {
	const cred = xCred();
	const known = () =>
		createFakeX({
			refreshTokens: { [xSecret().refreshToken]: FAKE_X_ACCOUNT_1 },
		});

	it("stores the new refresh token every time and the old one stops working", async () => {
		const fake = known();
		const first = await refresh(ctxOf(fake), cred);
		expect(first.secret.refreshToken).not.toBe(xSecret().refreshToken);
		expect(first.secret.accessToken).not.toBe(xSecret().accessToken);
		expect(first.secret.username).toBe("firstaccount");
		expect(first.refreshExpiresAt).toBeNull();
		const second = await refresh(ctxOf(fake), {
			...cred,
			secret: first.secret,
		});
		expect(second.secret.refreshToken).not.toBe(first.secret.refreshToken);
		expect(fake.liveRefreshTokens()).toEqual([second.secret.refreshToken]);
		expect(fake.calls.every((call) => call.authorization === BASIC)).toBe(true);
		expect(fake.calls[0]?.body?.get("grant_type")).toBe("refresh_token");
		expect(fake.calls.map((call) => call.url)).toEqual([TOKEN_URL, TOKEN_URL]);
	});

	it("maps a reused refresh token (400 invalid_grant) to reconnect", async () => {
		const fake = known();
		await refresh(ctxOf(fake), cred);
		await expect(refresh(ctxOf(fake), cred)).rejects.toBeInstanceOf(
			ReconnectNeededError,
		);
	});

	it("maps other 400s to permanent and 401 to reconnect", async () => {
		await expect(
			refresh(
				ctxOf(
					createFakeX({
						tokenFailure: { status: 400, error: "invalid_request" },
					}),
				),
				cred,
			),
		).rejects.toBeInstanceOf(PermanentError);
		await expect(
			refresh(ctxOf(createFakeX({ tokenFailure: { status: 401 } })), cred),
		).rejects.toBeInstanceOf(ReconnectNeededError);
	});

	it("keeps the old refresh token when X sends none", async () => {
		const ctx = xCtx({
			env,
			fetch: (async () =>
				Response.json({
					access_token: "a2",
					expires_in: 7200,
				})) as typeof fetch,
		});
		const out = await refresh(ctx, cred);
		expect(out.secret.refreshToken).toBe(xSecret().refreshToken);
		expect(out.secret.accessToken).toBe("a2");
	});
});

describe("revoke", () => {
	const cred = xCred();
	const known = (options = {}) =>
		createFakeX({
			refreshTokens: { [xSecret().refreshToken]: FAKE_X_ACCOUNT_1 },
			...options,
		});

	it("posts the refresh token with the Basic header", async () => {
		const fake = known();
		await revoke(ctxOf(fake), cred);
		expect(fake.calls).toHaveLength(1);
		expect(fake.calls[0]).toMatchObject({
			url: REVOKE_URL,
			method: "POST",
			authorization: BASIC,
		});
		expect(fake.calls[0]?.body?.get("token")).toBe(xSecret().refreshToken);
		expect(fake.calls[0]?.body?.get("token_type_hint")).toBe("refresh_token");
		expect(fake.liveRefreshTokens()).toEqual([]);
	});

	it("counts a token X no longer knows as done", async () => {
		await expect(
			revoke(
				ctxOf(
					known({ revokeFailure: { status: 400, error: "invalid_token" } }),
				),
				cred,
			),
		).resolves.toBeUndefined();
	});

	it("maps a refusal, a server error and a lost answer", async () => {
		await expect(
			revoke(
				ctxOf(
					known({ revokeFailure: { status: 400, error: "invalid_request" } }),
				),
				cred,
			),
		).rejects.toBeInstanceOf(PermanentError);
		await expect(
			revoke(ctxOf(known({ revokeFailure: { status: 500 } })), cred),
		).rejects.toBeInstanceOf(RetryableError);
		await expect(
			revoke(
				xCtx({
					env,
					fetch: (async () => {
						throw new TypeError("fetch failed");
					}) as typeof fetch,
				}),
				cred,
			),
		).rejects.toBeInstanceOf(UnknownOutcomeError);
	});
});
