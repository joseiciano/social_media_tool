import { describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import {
	createFakeGoogle,
	FAKE_CHANNEL_1,
	FAKE_CLIENT_ID,
	FAKE_CLIENT_SECRET,
} from "./fake-google";
import { REVOKE_URL, TOKEN_URL } from "./google";
import { refresh } from "./refresh";
import { revoke } from "./revoke";
import { YoutubeSecret } from "./secret";
import { youtubeCred, youtubeCtx, youtubeSecret } from "./test-support";

const known = () => ({
	refreshTokens: { [youtubeSecret().refreshToken]: FAKE_CHANNEL_1 },
});

const thrown = (run: () => Promise<unknown>) =>
	run().then(
		() => undefined,
		(error: unknown) => error,
	);

describe("refresh", () => {
	it("returns a secret that parses, the same refresh token and a later expiry", async () => {
		const fake = createFakeGoogle(known());
		const now = new Date("2030-06-01T00:00:00.000Z");
		const cred = youtubeCred();
		const result = await refresh(
			youtubeCtx({ fetch: fake.fetch, now: () => now }),
			cred,
		);
		expect(YoutubeSecret.safeParse(result.secret).success).toBe(true);
		expect(result.secret.accessToken).not.toBe(cred.secret.accessToken);
		expect(result.secret.refreshToken).toBe(cred.secret.refreshToken);
		expect(result.secret.channelId).toBe(cred.secret.channelId);
		expect(result.accessExpiresAt?.toISOString()).toBe(
			new Date(now.getTime() + 3599 * 1000).toISOString(),
		);
		expect(result.refreshExpiresAt).toBeNull();
		expect(result.scopes).toEqual(cred.scopes);
	});

	it("posts the refresh grant with the client id and secret to the token URL", async () => {
		const fake = createFakeGoogle(known());
		await refresh(youtubeCtx({ fetch: fake.fetch }), youtubeCred());
		expect(fake.calls).toHaveLength(1);
		const [call] = fake.calls;
		expect(call?.url).toBe(TOKEN_URL);
		expect(call?.method).toBe("POST");
		expect(Object.fromEntries(call?.body ?? [])).toEqual({
			grant_type: "refresh_token",
			refresh_token: youtubeSecret().refreshToken,
			client_id: FAKE_CLIENT_ID,
			client_secret: FAKE_CLIENT_SECRET,
		});
	});

	it("keeps the refresh expiry of the credential and does not move it", async () => {
		const fake = createFakeGoogle(known());
		const refreshExpiresAt = new Date("2030-06-08T00:00:00.000Z");
		const result = await refresh(
			youtubeCtx({ fetch: fake.fetch }),
			youtubeCred({ refreshExpiresAt }),
		);
		expect(result.refreshExpiresAt).toEqual(refreshExpiresAt);
	});

	it("keeps a refresh token that Google sends in the answer", async () => {
		const fake = createFakeGoogle({ ...known(), rotateRefreshToken: true });
		const result = await refresh(
			youtubeCtx({ fetch: fake.fetch }),
			youtubeCred(),
		);
		expect(result.secret.refreshToken).not.toBe(youtubeSecret().refreshToken);
	});

	it("maps invalid_grant to ReconnectNeededError", async () => {
		const fake = createFakeGoogle();
		const error = await thrown(() =>
			refresh(youtubeCtx({ fetch: fake.fetch }), youtubeCred()),
		);
		expect(error).toBeInstanceOf(ReconnectNeededError);
	});

	it("maps the other failures: 401 reconnect, 429 and 5xx retry, other 4xx permanent", async () => {
		const cases = [
			[401, ReconnectNeededError],
			[429, RetryableError],
			[503, RetryableError],
			[400, PermanentError],
		] as const;
		for (const [status, type] of cases) {
			const fake = createFakeGoogle({
				...known(),
				tokenFailure: { status, error: "invalid_request" },
			});
			const error = await thrown(() =>
				refresh(youtubeCtx({ fetch: fake.fetch }), youtubeCred()),
			);
			expect(error, String(status)).toBeInstanceOf(type);
		}
	});

	it("maps a network failure to RetryableError and refuses a redirect", async () => {
		const down = (() => Promise.reject(new Error("down"))) as typeof fetch;
		expect(
			await thrown(() => refresh(youtubeCtx({ fetch: down }), youtubeCred())),
		).toBeInstanceOf(RetryableError);
		const redirect = (() =>
			Promise.resolve(
				new Response(null, {
					status: 302,
					headers: { location: "https://evil.example/" },
				}),
			)) as typeof fetch;
		expect(
			await thrown(() =>
				refresh(youtubeCtx({ fetch: redirect }), youtubeCred()),
			),
		).toBeInstanceOf(PermanentError);
	});

	it("is a PermanentError when Google sends an answer in the wrong shape", async () => {
		const wrong = (() =>
			Promise.resolve(Response.json({ nope: true }))) as typeof fetch;
		expect(
			await thrown(() => refresh(youtubeCtx({ fetch: wrong }), youtubeCred())),
		).toBeInstanceOf(PermanentError);
	});

	it("is a PermanentError when the client secrets are not set", async () => {
		const ctx = youtubeCtx({
			env: { ...youtubeCtx().env, YOUTUBE_CLIENT_SECRET: "" },
		});
		expect(await thrown(() => refresh(ctx, youtubeCred()))).toBeInstanceOf(
			PermanentError,
		);
	});

	it("never puts a token in an error message", async () => {
		const fake = createFakeGoogle();
		const error = await thrown(() =>
			refresh(youtubeCtx({ fetch: fake.fetch }), youtubeCred()),
		);
		const text = String((error as Error).message);
		expect(text).not.toContain(youtubeSecret().refreshToken);
		expect(text).not.toContain(FAKE_CLIENT_SECRET);
	});
});

describe("revoke", () => {
	it("posts the refresh token to the revoke URL and Google forgets it", async () => {
		const fake = createFakeGoogle(known());
		await revoke(youtubeCtx({ fetch: fake.fetch }), youtubeCred());
		expect(fake.calls).toHaveLength(1);
		const [call] = fake.calls;
		expect(call?.url).toBe(REVOKE_URL);
		expect(Object.fromEntries(call?.body ?? [])).toEqual({
			token: youtubeSecret().refreshToken,
		});
		expect(fake.liveRefreshTokens()).toEqual([]);
	});

	it("counts a 400 invalid_token as done", async () => {
		const fake = createFakeGoogle();
		await expect(
			revoke(youtubeCtx({ fetch: fake.fetch }), youtubeCred()),
		).resolves.toBeUndefined();
	});

	it("maps other failures: other 400 permanent, 401 reconnect, 429 and 5xx retry", async () => {
		const cases = [
			[400, "invalid_request", PermanentError],
			[401, "invalid_request", ReconnectNeededError],
			[429, "invalid_request", RetryableError],
			[500, "invalid_request", RetryableError],
		] as const;
		for (const [status, error, type] of cases) {
			const fake = createFakeGoogle({ revokeFailure: { status, error } });
			const caught = await thrown(() =>
				revoke(youtubeCtx({ fetch: fake.fetch }), youtubeCred()),
			);
			expect(caught, String(status)).toBeInstanceOf(type);
		}
	});

	it("is UnknownOutcomeError on a network failure and refuses a redirect", async () => {
		const down = (() => Promise.reject(new Error("down"))) as typeof fetch;
		expect(
			await thrown(() => revoke(youtubeCtx({ fetch: down }), youtubeCred())),
		).toBeInstanceOf(UnknownOutcomeError);
		const redirect = (() =>
			Promise.resolve(
				new Response(null, {
					status: 302,
					headers: { location: "https://evil.example/" },
				}),
			)) as typeof fetch;
		expect(
			await thrown(() =>
				revoke(youtubeCtx({ fetch: redirect }), youtubeCred()),
			),
		).toBeInstanceOf(PermanentError);
	});
});
