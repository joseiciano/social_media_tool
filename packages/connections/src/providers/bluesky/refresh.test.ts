import { describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import {
	createFakePds,
	FAKE_ADA_REFRESH_TOKEN,
	FAKE_ADA_TOKEN,
} from "./fake-pds";
import { refresh } from "./refresh";
import { revoke } from "./revoke";
import { BlueskySecret } from "./secret";
import { blueskyCred, blueskyCtx } from "./test-support";

const TOKEN_URL = "https://bsky.social/oauth/token";
const REVOKE_URL = "https://bsky.social/oauth/revoke";

type Fetch = typeof fetch;

/** The fake world, with one URL answered differently. */
function withOverride(
	base: Fetch,
	match: (url: URL) => boolean,
	answer: () => Response | Promise<Response>,
): Fetch {
	return ((input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		return match(url) ? answer() : base(input, init);
	}) as Fetch;
}

const thrown = (run: () => Promise<unknown>) =>
	run().then(
		() => undefined,
		(error: unknown) => error,
	);

describe("refresh", () => {
	it("returns a new secret that parses, with a later expiry and a rotated refresh token", async () => {
		const fake = createFakePds();
		const now = new Date("2030-06-01T00:00:00.000Z");
		const cred = blueskyCred();
		const result = await refresh(
			blueskyCtx({ fetch: fake.fetch, now: () => now }),
			cred,
		);
		expect(BlueskySecret.safeParse(result.secret).success).toBe(true);
		expect(result.secret.did).toBe(cred.secret.did);
		expect(result.secret.dpopJwk).toEqual(cred.secret.dpopJwk);
		expect(result.secret.authMethod).toEqual(cred.secret.authMethod);
		expect(result.secret.tokenSet.access_token).not.toBe(FAKE_ADA_TOKEN);
		expect(result.secret.tokenSet.refresh_token).toBeTruthy();
		expect(result.secret.tokenSet.refresh_token).not.toBe(
			FAKE_ADA_REFRESH_TOKEN,
		);
		expect(result.accessExpiresAt).toBeInstanceOf(Date);
		expect(result.accessExpiresAt?.toISOString()).toBe(
			result.secret.tokenSet.expires_at,
		);
		expect(result.accessExpiresAt?.getTime()).toBeGreaterThan(Date.now());
		expect(result.scopes).toEqual(["atproto", "transition:generic"]);
		expect(fake.calls.filter((call) => call.url === TOKEN_URL)).toHaveLength(1);
	});

	it("refreshes even when the stored token is far from its end", async () => {
		const fake = createFakePds();
		await refresh(blueskyCtx({ fetch: fake.fetch }), blueskyCred());
		expect(fake.calls.some((call) => call.url === TOKEN_URL)).toBe(true);
	});

	it("the new secret works for the next call and the old refresh token does not", async () => {
		const fake = createFakePds();
		const first = await refresh(
			blueskyCtx({ fetch: fake.fetch }),
			blueskyCred(),
		);
		const second = await refresh(
			blueskyCtx({ fetch: fake.fetch }),
			blueskyCred({ secret: first.secret }),
		);
		expect(second.secret.tokenSet.refresh_token).not.toBe(
			first.secret.tokenSet.refresh_token,
		);
		const replay = await thrown(() =>
			refresh(blueskyCtx({ fetch: fake.fetch }), blueskyCred()),
		);
		expect(replay).toBeInstanceOf(ReconnectNeededError);
	});

	it("stores no refresh token when the server sends none, because the old one is used up", async () => {
		const fake = createFakePds();
		const answered = withOverride(
			fake.fetch,
			(url) => url.href === TOKEN_URL,
			() =>
				Response.json({
					access_token: "fresh-access",
					token_type: "DPoP",
					expires_in: 600,
					sub: blueskyCred().secret.did,
					scope: "atproto transition:generic",
				}),
		);
		const result = await refresh(
			blueskyCtx({ fetch: answered }),
			blueskyCred(),
		);
		expect(result.secret.tokenSet.access_token).toBe("fresh-access");
		expect(result.secret.tokenSet.refresh_token).toBeUndefined();
	});

	it("returns the new secret when a library step after the token exchange fails", async () => {
		const fake = createFakePds();
		let exchanged = false;
		const flaky = ((input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			if (url.href === TOKEN_URL) exchanged = true;
			else if (
				exchanged &&
				url.pathname === "/.well-known/oauth-authorization-server"
			) {
				return Promise.resolve(new Response("{}", { status: 503 }));
			}
			return fake.fetch(input, init);
		}) as Fetch;
		const result = await refresh(blueskyCtx({ fetch: flaky }), blueskyCred());
		expect(exchanged).toBe(true);
		expect(result.secret.tokenSet.refresh_token).toMatch(/^fake-refresh-/);
	});

	it("an invalid_grant means reconnect needed", async () => {
		const fake = createFakePds(undefined, {
			refreshFailure: { status: 400, error: "invalid_grant" },
		});
		const error = await thrown(() =>
			refresh(blueskyCtx({ fetch: fake.fetch }), blueskyCred()),
		);
		expect(error).toBeInstanceOf(ReconnectNeededError);
	});

	it("a 401 from the token endpoint means reconnect needed", async () => {
		const fake = createFakePds(undefined, {
			refreshFailure: { status: 401, error: "invalid_token" },
		});
		const error = await thrown(() =>
			refresh(blueskyCtx({ fetch: fake.fetch }), blueskyCred()),
		);
		expect(error).toBeInstanceOf(ReconnectNeededError);
	});

	it("a 429 is retryable and carries the reset time", async () => {
		const fake = createFakePds();
		const limited = withOverride(
			fake.fetch,
			(url) => url.href === TOKEN_URL,
			() =>
				new Response("{}", { status: 429, headers: { "retry-after": "120" } }),
		);
		const error = await thrown(() =>
			refresh(blueskyCtx({ fetch: limited }), blueskyCred()),
		);
		expect(error).toBeInstanceOf(RetryableError);
		expect((error as RetryableError).retryAfterSeconds).toBe(120);
	});

	it("a 5xx is retryable", async () => {
		const fake = createFakePds(undefined, {
			refreshFailure: { status: 503, error: "server_error" },
		});
		const error = await thrown(() =>
			refresh(blueskyCtx({ fetch: fake.fetch }), blueskyCred()),
		);
		expect(error).toBeInstanceOf(RetryableError);
	});

	it("a network failure is retryable", async () => {
		const down = (() => Promise.reject(new TypeError("fetch failed"))) as Fetch;
		const error = await thrown(() =>
			refresh(blueskyCtx({ fetch: down }), blueskyCred()),
		);
		expect(error).toBeInstanceOf(RetryableError);
	});

	it("another 4xx is permanent", async () => {
		const fake = createFakePds(undefined, {
			refreshFailure: { status: 400, error: "invalid_client" },
		});
		const error = await thrown(() =>
			refresh(blueskyCtx({ fetch: fake.fetch }), blueskyCred()),
		);
		expect(error).toBeInstanceOf(PermanentError);
	});

	it("refuses a redirect from the token endpoint", async () => {
		const fake = createFakePds();
		const redirected = withOverride(
			fake.fetch,
			(url) => url.href === TOKEN_URL,
			() =>
				new Response(null, {
					status: 302,
					headers: { location: "https://169.254.169.254/" },
				}),
		);
		const error = await thrown(() =>
			refresh(blueskyCtx({ fetch: redirected }), blueskyCred()),
		);
		expect(error).toBeInstanceOf(PermanentError);
	});

	it("does not put a token, key or DID in an error message", async () => {
		const cred = blueskyCred();
		const fake = createFakePds(undefined, {
			refreshFailure: { status: 400, error: "invalid_grant" },
		});
		const error = (await thrown(() =>
			refresh(blueskyCtx({ fetch: fake.fetch }), cred),
		)) as Error;
		for (const secret of [
			cred.secret.tokenSet.access_token,
			cred.secret.tokenSet.refresh_token ?? "",
			cred.secret.dpopJwk.d ?? "",
			cred.secret.did,
		]) {
			expect(error.message).not.toContain(secret);
		}
	});
});

describe("revoke", () => {
	it("posts the token to the revocation endpoint of the server metadata", async () => {
		const fake = createFakePds();
		await revoke(blueskyCtx({ fetch: fake.fetch }), blueskyCred());
		expect(fake.calls.filter((call) => call.url === REVOKE_URL)).toEqual([
			{ method: "POST", url: REVOKE_URL, clientAuth: "none" },
		]);
	});

	it("the token no longer works after the revoke", async () => {
		const fake = createFakePds();
		await revoke(blueskyCtx({ fetch: fake.fetch }), blueskyCred());
		const after = await thrown(() =>
			refresh(blueskyCtx({ fetch: fake.fetch }), blueskyCred()),
		);
		expect(after).toBeDefined();
		const profile = await fake.fetch(
			"https://pds.example.test/xrpc/app.bsky.actor.getProfile?actor=x",
		);
		expect(profile.status).toBe(401);
	});

	it("resolves without a post when the metadata has no endpoint", async () => {
		const fake = createFakePds(undefined, { noRevocationEndpoint: true });
		await expect(
			revoke(blueskyCtx({ fetch: fake.fetch }), blueskyCred()),
		).resolves.toBeUndefined();
		expect(fake.calls.some((call) => call.url === REVOKE_URL)).toBe(false);
	});

	it("resolves when the endpoint refuses the post with a 4xx", async () => {
		const fake = createFakePds(undefined, { revocationStatus: 400 });
		await expect(
			revoke(blueskyCtx({ fetch: fake.fetch }), blueskyCred()),
		).resolves.toBeUndefined();
		expect(fake.calls.some((call) => call.url === REVOKE_URL)).toBe(true);
	});

	it("a 5xx or 429 on the post is retryable", async () => {
		for (const revocationStatus of [500, 429]) {
			const fake = createFakePds(undefined, { revocationStatus });
			const error = await thrown(() =>
				revoke(blueskyCtx({ fetch: fake.fetch }), blueskyCred()),
			);
			expect(error).toBeInstanceOf(RetryableError);
		}
	});

	it("a network failure on the post is an unknown outcome", async () => {
		const fake = createFakePds();
		const cut = ((input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			return url.href === REVOKE_URL
				? Promise.reject(new TypeError("fetch failed"))
				: fake.fetch(input, init);
		}) as Fetch;
		const error = await thrown(() =>
			revoke(blueskyCtx({ fetch: cut }), blueskyCred()),
		);
		expect(error).toBeInstanceOf(UnknownOutcomeError);
	});

	it("a server that cannot be reached is an unknown outcome", async () => {
		const down = (() => Promise.reject(new TypeError("fetch failed"))) as Fetch;
		const error = await thrown(() =>
			revoke(blueskyCtx({ fetch: down }), blueskyCred()),
		);
		expect(error).toBeInstanceOf(UnknownOutcomeError);
	});

	it("server metadata that fails with a 5xx is retryable", async () => {
		const fake = createFakePds();
		const broken = withOverride(
			fake.fetch,
			(url) => url.pathname === "/.well-known/oauth-authorization-server",
			() => new Response("{}", { status: 503 }),
		);
		const error = await thrown(() =>
			revoke(blueskyCtx({ fetch: broken }), blueskyCred()),
		);
		expect(error).toBeInstanceOf(RetryableError);
	});
});
