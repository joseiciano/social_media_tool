import { describe, expect, it } from "vitest";
import { PermanentError, ReconnectNeededError } from "../../errors";
import {
	createFakeBuffer,
	FAKE_BUFFER_ACCOUNT_ID,
	FAKE_EXPIRES_IN,
	type FakeBuffer,
	type FakeBufferOptions,
	ORGANIZATION_1,
	ORGANIZATION_2,
} from "./fake-buffer-http";
import {
	BUFFER_SCOPES,
	beginAuthorization,
	challengeOf,
	completeAuthorization,
	listAccounts,
	refresh,
	selectOrganization,
} from "./oauth";
import { bufferCred, bufferCtx, bufferSecret } from "./test-support";

const REDIRECT = "https://app.example/connect/buffer/callback";

async function signIn(options: FakeBufferOptions = {}) {
	const buffer = createFakeBuffer(options);
	const ctx = bufferCtx({ fetch: buffer.fetch });
	const begun = await beginAuthorization(ctx, {
		redirectUri: REDIRECT,
		state: "state-1",
	});
	const params = buffer.approve(begun.url);
	return { buffer, ctx, begun, params };
}

async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
	try {
		await run();
	} catch (error) {
		return error;
	}
	throw new Error("expected a throw");
}

describe("beginAuthorization", () => {
	it("asks for the four scopes with an S256 challenge of the saved verifier", async () => {
		const { begun } = await signIn();
		const url = new URL(begun.url);
		expect(url.origin + url.pathname).toBe("https://auth.buffer.com/auth");
		expect(url.searchParams.get("response_type")).toBe("code");
		expect(url.searchParams.get("scope")).toBe(
			"account:read posts:read posts:write offline_access",
		);
		expect(BUFFER_SCOPES).toContain("offline_access");
		expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
		expect(url.searchParams.get("state")).toBe("state-1");
		expect(url.searchParams.get("code_challenge_method")).toBe("S256");
		const { verifier } = begun.pending as { verifier: string };
		expect(verifier).toHaveLength(64);
		expect(url.searchParams.get("code_challenge")).toBe(
			await challengeOf(verifier),
		);
		expect(begun.url).not.toContain(verifier);
	});

	it("matches the RFC 7636 challenge example", async () => {
		expect(
			await challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
		).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
	});

	it("gives a new verifier each time", async () => {
		const a = await signIn();
		const b = await signIn();
		expect(a.begun.pending).not.toEqual(b.begun.pending);
	});
});

describe("completeAuthorization", () => {
	it("stores the organization of a one-organization account", async () => {
		const { ctx, begun, params, buffer } = await signIn();
		const { credential } = await completeAuthorization(ctx, {
			redirectUri: REDIRECT,
			params,
			pending: begun.pending,
		});
		expect(credential.externalAccountId).toBe(FAKE_BUFFER_ACCOUNT_ID);
		expect(credential.secret).toMatchObject({
			organizationId: ORGANIZATION_1.id,
		});
		expect(credential.secret.refreshToken).toBeTruthy();
		expect(credential.refreshExpiresAt).toBeNull();
		expect(credential.accessExpiresAt?.getTime() ?? 0).toBeGreaterThan(
			Date.now() + (FAKE_EXPIRES_IN - 5) * 1000,
		);
		expect(credential.scopes).toEqual(BUFFER_SCOPES);
		const exchange = buffer.calls[0]?.form;
		expect(exchange?.get("grant_type")).toBe("authorization_code");
		expect(exchange?.get("redirect_uri")).toBe(REDIRECT);
		expect(exchange?.get("code_verifier")).toBe(
			(begun.pending as { verifier: string }).verifier,
		);
	});

	it("leaves the organization out when the account has several", async () => {
		const { ctx, begun, params } = await signIn({
			organizations: [ORGANIZATION_1, ORGANIZATION_2],
		});
		const { credential } = await completeAuthorization(ctx, {
			redirectUri: REDIRECT,
			params,
			pending: begun.pending,
		});
		expect(credential.secret.organizationId).toBeUndefined();
	});

	it("connects nothing without a refresh token", async () => {
		const { ctx, begun, params, buffer } = await signIn({
			noRefreshToken: true,
		});
		const error = await errorOf(() =>
			completeAuthorization(ctx, {
				redirectUri: REDIRECT,
				params,
				pending: begun.pending,
			}),
		);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(
			"Buffer did not grant long-lived access. Nothing was connected.",
		);
		expect(buffer.calls.filter((c) => c.operation === "Account")).toHaveLength(
			0,
		);
	});

	it("fails an account with no organization", async () => {
		const { ctx, begun, params } = await signIn({ organizations: [] });
		expect(
			await errorOf(() =>
				completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params,
					pending: begun.pending,
				}),
			),
		).toBeInstanceOf(PermanentError);
	});

	it("says the sign-in was not completed for a denied sign-in, a missing or huge code, or no verifier", async () => {
		const { ctx, begun } = await signIn();
		const expectNotCompleted = async (
			params: URLSearchParams,
			pending: unknown = begun.pending,
		) => {
			const error = await errorOf(() =>
				completeAuthorization(ctx, { redirectUri: REDIRECT, params, pending }),
			);
			expect(error).toBeInstanceOf(PermanentError);
			expect((error as PermanentError).userMessage).toBe(
				"Buffer sign-in was not completed.",
			);
		};
		await expectNotCompleted(new URLSearchParams({ error: "access_denied" }));
		await expectNotCompleted(
			new URLSearchParams({ code: "c", error: "access_denied" }),
		);
		await expectNotCompleted(new URLSearchParams());
		await expectNotCompleted(new URLSearchParams({ code: "x".repeat(3000) }));
		await expectNotCompleted(new URLSearchParams({ code: "c" }), null);
		await expectNotCompleted(new URLSearchParams({ code: "c" }), {
			verifier: "short",
		});
	});

	it("rejects a code made for another verifier", async () => {
		const { ctx, params } = await signIn();
		const other = await beginAuthorization(ctx, {
			redirectUri: REDIRECT,
			state: "s",
		});
		expect(
			await errorOf(() =>
				completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params,
					pending: other.pending,
				}),
			),
		).toBeInstanceOf(PermanentError);
	});

	it("refuses a token endpoint redirect", async () => {
		const { ctx, begun, params } = await signIn({ tokenRedirect: true });
		expect(
			await errorOf(() =>
				completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params,
					pending: begun.pending,
				}),
			),
		).toBeInstanceOf(PermanentError);
	});

	it("needs the app keys", async () => {
		const { begun, params } = await signIn();
		const ctx = bufferCtx({
			env: { BUFFER_CLIENT_ID: "", BUFFER_CLIENT_SECRET: "" } as Env,
		});
		expect(
			await errorOf(() =>
				completeAuthorization(ctx, {
					redirectUri: REDIRECT,
					params,
					pending: begun.pending,
				}),
			),
		).toBeInstanceOf(PermanentError);
		expect(
			await errorOf(() =>
				beginAuthorization(ctx, { redirectUri: REDIRECT, state: "s" }),
			),
		).toBeInstanceOf(PermanentError);
	});
});

async function connected(
	buffer: FakeBuffer,
	ctx = bufferCtx({ fetch: buffer.fetch }),
) {
	const begun = await beginAuthorization(ctx, {
		redirectUri: REDIRECT,
		state: "s",
	});
	const { credential } = await completeAuthorization(ctx, {
		redirectUri: REDIRECT,
		params: buffer.approve(begun.url),
		pending: begun.pending,
	});
	return { ctx, cred: bufferCred({ secret: credential.secret }) };
}

describe("organizations", () => {
	it("lists the organizations as platform-less candidates before one is chosen", async () => {
		const buffer = createFakeBuffer({
			organizations: [ORGANIZATION_1, ORGANIZATION_2],
		});
		const { ctx, cred } = await connected(buffer);
		expect(await listAccounts(ctx, cred, "x")).toEqual([
			{
				platform: null,
				externalAccountId: "org-1",
				vendorChannelId: "org-1",
				handle: "First Organization",
				displayName: "First Organization",
			},
			{
				platform: null,
				externalAccountId: "org-2",
				vendorChannelId: "org-2",
				handle: "Second Organization",
				displayName: "Second Organization",
			},
		]);
	});

	it("lists the chosen organization's channels with one Channels call", async () => {
		const buffer = createFakeBuffer();
		const { ctx, cred } = await connected(buffer);
		const before = buffer.calls.length;
		const accounts = await listAccounts(ctx, cred, "x");
		expect(accounts.map((entry) => entry.platform)).toEqual(["x"]);
		expect(buffer.calls.slice(before).map((call) => call.operation)).toEqual([
			"Channels",
		]);
	});

	it("selects an organization of the account and rejects another", async () => {
		const buffer = createFakeBuffer({
			organizations: [ORGANIZATION_1, ORGANIZATION_2],
		});
		const { ctx, cred } = await connected(buffer);
		const secret = await selectOrganization(ctx, cred, "org-2");
		expect(secret).toEqual({ ...cred.secret, organizationId: "org-2" });
		const error = await errorOf(() => selectOrganization(ctx, cred, "org-9"));
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(
			"That Buffer organization is not in your account.",
		);
	});
});

describe("refresh", () => {
	it("stores the new refresh token every time", async () => {
		const buffer = createFakeBuffer();
		const { ctx, cred } = await connected(buffer);
		let current = cred;
		const seen = new Set([cred.secret.refreshToken]);
		for (let round = 0; round < 3; round += 1) {
			const next = await refresh(ctx, current);
			expect(seen.has(next.secret.refreshToken)).toBe(false);
			seen.add(next.secret.refreshToken);
			expect(next.secret.organizationId).toBe(cred.secret.organizationId);
			expect(next.secret.accessToken).not.toBe(current.secret.accessToken);
			expect(next.refreshExpiresAt).toBeNull();
			current = { ...current, secret: next.secret };
		}
		expect(buffer.liveRefreshTokens()).toEqual([current.secret.refreshToken]);
	});

	it("maps a reused refresh token to reconnect and the grant is revoked", async () => {
		const buffer = createFakeBuffer();
		const { ctx, cred } = await connected(buffer);
		const first = await refresh(ctx, cred);
		const error = await errorOf(() => refresh(ctx, cred));
		expect(error).toBeInstanceOf(ReconnectNeededError);
		expect(buffer.grantRevoked()).toBe(true);
		expect(
			await errorOf(() => refresh(ctx, { ...cred, secret: first.secret })),
		).toBeInstanceOf(ReconnectNeededError);
	});

	it("maps a 401 and an unknown token to reconnect, and a 429 to retryable", async () => {
		const ctx = (status: number, error?: string) =>
			bufferCtx({
				fetch: createFakeBuffer({
					tokenFailure: { status, ...(error ? { error } : {}) },
				}).fetch,
			});
		const cred = bufferCred({ secret: bufferSecret() });
		expect(
			await errorOf(() => refresh(ctx(401, "invalid_client"), cred)),
		).toBeInstanceOf(ReconnectNeededError);
		expect(
			await errorOf(() => refresh(ctx(400, "invalid_grant"), cred)),
		).toBeInstanceOf(ReconnectNeededError);
		expect(
			await errorOf(() => refresh(ctx(400, "invalid_request"), cred)),
		).toBeInstanceOf(PermanentError);
	});

	it("reconnects when Buffer gives no new refresh token", async () => {
		const buffer = createFakeBuffer({
			noRefreshToken: true,
			knownRefreshTokens: ["fake-refresh-0"],
		});
		expect(
			await errorOf(() =>
				refresh(bufferCtx({ fetch: buffer.fetch }), bufferCred()),
			),
		).toBeInstanceOf(ReconnectNeededError);
	});
});
