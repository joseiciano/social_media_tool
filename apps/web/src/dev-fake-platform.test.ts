import { env } from "cloudflare:workers";
import { UnauthenticatedError } from "@app/auth";
import {
	getAdapter,
	ReconnectNeededError,
	RetryableError,
} from "@app/connections";
import { withStepDb } from "@app/db";
import { describe, expect, it } from "vitest";
import {
	handleFakeAuthorizeGet,
	handleFakeAuthorizePost,
	handleFakeCalls,
	handleFakeFaults,
	handleFakeUse,
} from "./dev-fake-platform";

const on = {
	...env,
	DEV_ROUTES: "1",
	BETTER_AUTH_URL: "http://localhost:5173",
};
const off = { ...on, DEV_ROUTES: undefined } as unknown as typeof on;
const zero = { ...on, DEV_ROUTES: "0" };
const REDIRECT = "http://localhost:5173/connect/fake/callback";

const authorizeUrl = (redirect = REDIRECT, state = "st-1") =>
	new URL(
		`http://localhost:5173/__dev/fake-oauth/authorize?redirect_uri=${encodeURIComponent(redirect)}&state=${state}`,
	);

function post(fields: Record<string, string>) {
	return new Request("http://localhost:5173/__dev/fake-oauth/authorize", {
		method: "POST",
		body: new URLSearchParams(fields),
	});
}

const faultsRequest = (body: unknown) =>
	new Request("http://localhost:5173/__dev/fake-platform/faults", {
		method: "POST",
		body: typeof body === "string" ? body : JSON.stringify(body),
	});

describe("without DEV_ROUTES=1 every Fake route is 404", () => {
	it.each([
		["unset", off],
		["0", zero],
	])("DEV_ROUTES %s", async (_label, e) => {
		expect(handleFakeAuthorizeGet(e, authorizeUrl()).status).toBe(404);
		expect(
			(
				await handleFakeAuthorizePost(
					e,
					post({
						redirect_uri: REDIRECT,
						state: "s",
						handle: "a",
						accounts: "1",
					}),
				)
			).status,
		).toBe(404);
		expect(
			(await handleFakeFaults(e, faultsRequest({ refresh: "reconnect" })))
				.status,
		).toBe(404);
		expect((await handleFakeCalls(e, new URL("http://x/calls"))).status).toBe(
			404,
		);
	});

	it("does not store a fault when the flag is off", async () => {
		await handleFakeFaults(off, faultsRequest({ refresh: "permanent" }));
		expect(await env.HEARTBEAT_KV.get("fake:fault:refresh")).toBeNull();
	});
});

describe("sign-in page", () => {
	it("shows a handle field, Number of accounts, Allow and Deny", async () => {
		const response = handleFakeAuthorizeGet(on, authorizeUrl());
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/html");
		const html = await response.text();
		expect(html).toContain('for="handle"');
		expect(html).toContain("Number of accounts");
		expect(html).toContain('min="1" max="3"');
		expect(html).toContain(">Allow<");
		expect(html).toContain(">Deny<");
		expect(html).toContain('<html lang="en">');
	});

	it("labels the count as Buffer organizations for the fake Buffer sign-in, and accepts its callback", async () => {
		const bufferRedirect = "http://localhost:5173/connect/buffer/callback";
		const url = authorizeUrl(bufferRedirect);
		url.searchParams.set("provider", "buffer");
		const response = handleFakeAuthorizeGet(on, url);
		expect(response.status).toBe(200);
		expect(await response.text()).toContain("Number of Buffer organizations");
		expect(
			handleFakeAuthorizeGet(on, authorizeUrl(bufferRedirect)).status,
		).toBe(200);
		expect(
			handleFakeAuthorizeGet(
				on,
				authorizeUrl("http://localhost:5173/connect/x/callback"),
			).status,
		).toBe(400);
	});

	it("escapes the state it echoes", async () => {
		const response = handleFakeAuthorizeGet(
			on,
			authorizeUrl(REDIRECT, '"><script>x</script>'),
		);
		const html = await response.text();
		expect(html).not.toContain("<script>x");
		expect(html).toContain("&lt;script&gt;");
	});

	it.each([
		["another origin", "https://evil.example/connect/fake/callback"],
		["another path", "http://localhost:5173/channels"],
		["a query string", `${REDIRECT}?x=1`],
		["a fragment", `${REDIRECT}#x`],
		["not a url", "not a url"],
		["a javascript url", "javascript:alert(1)"],
	])("refuses a redirect to %s", async (_label, redirect) => {
		expect(handleFakeAuthorizeGet(on, authorizeUrl(redirect)).status).toBe(400);
		const response = await handleFakeAuthorizePost(
			on,
			post({
				redirect_uri: redirect,
				state: "s",
				handle: "ada",
				accounts: "1",
				decision: "allow",
			}),
		);
		expect(response.status).toBe(400);
		expect(response.headers.get("location")).toBeNull();
	});

	it("refuses a missing state", () => {
		const url = new URL(authorizeUrl());
		url.searchParams.delete("state");
		expect(handleFakeAuthorizeGet(on, url).status).toBe(400);
	});

	it("Allow redirects to the callback with a code the adapter accepts, and the state", async () => {
		const response = await handleFakeAuthorizePost(
			on,
			post({
				redirect_uri: REDIRECT,
				state: "st-9",
				handle: "ada",
				accounts: "2",
				decision: "allow",
			}),
		);
		expect(response.status).toBe(303);
		const target = new URL(response.headers.get("location") ?? "");
		expect(target.origin + target.pathname).toBe(REDIRECT);
		expect(target.searchParams.get("state")).toBe("st-9");
		expect(target.searchParams.get("error")).toBeNull();
		const adapter = getAdapter("fake", on);
		const { credential } = await adapter.completeAuthorization(
			{ env: on, fetch, log: () => undefined, now: () => new Date() },
			{ redirectUri: REDIRECT, params: target.searchParams, pending: null },
		);
		expect(credential.externalAccountId).toBe("ada");
		expect((credential.secret as { accountCount: number }).accountCount).toBe(
			2,
		);
	});

	it("Deny redirects with error=access_denied and the state, and no code", async () => {
		const response = await handleFakeAuthorizePost(
			on,
			post({ redirect_uri: REDIRECT, state: "st-9", decision: "deny" }),
		);
		expect(response.status).toBe(303);
		const target = new URL(response.headers.get("location") ?? "");
		expect(target.searchParams.get("error")).toBe("access_denied");
		expect(target.searchParams.get("state")).toBe("st-9");
		expect(target.searchParams.get("code")).toBeNull();
	});

	it.each([
		["an empty handle", { handle: "", accounts: "1" }],
		["a handle with a space", { handle: "a b", accounts: "1" }],
		["zero accounts", { handle: "ada", accounts: "0" }],
		["four accounts", { handle: "ada", accounts: "4" }],
		["a fractional count", { handle: "ada", accounts: "1.5" }],
	])("Allow with %s is 400", async (_label, fields) => {
		const response = await handleFakeAuthorizePost(
			on,
			post({
				redirect_uri: REDIRECT,
				state: "s",
				decision: "allow",
				...fields,
			}),
		);
		expect(response.status).toBe(400);
	});

	it("answers 400 to a body that is not a form", async () => {
		const response = await handleFakeAuthorizePost(
			on,
			new Request("http://x/", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{}",
			}),
		);
		expect(response.status).toBe(400);
	});
});

describe("faults and calls routes", () => {
	const cred = () => ({
		credentialId: `cred-${crypto.randomUUID()}`,
		workspaceId: "w",
		externalAccountId: "ada",
		secret: {
			accessToken: "fake-at-1",
			refreshToken: `fake-rt-${crypto.randomUUID()}`,
			handle: "ada",
			accountCount: 1,
		},
		accessExpiresAt: new Date(Date.now() + 3_600_000),
		refreshExpiresAt: null,
		scopes: [],
	});
	const ctx = () => ({
		env: on,
		fetch,
		log: () => undefined,
		now: () => new Date(),
	});

	it("POST faults then a refresh fails as set, and GET calls lists it", async () => {
		const adapter = getAdapter("fake", on);
		const c = cred();
		const set = await handleFakeFaults(
			on,
			faultsRequest({ refresh: "reconnect" }),
		);
		expect(set.status).toBe(200);
		await expect(adapter.refresh?.(ctx(), c)).rejects.toBeInstanceOf(
			ReconnectNeededError,
		);
		await expect(adapter.refresh?.(ctx(), c)).resolves.toBeDefined();
		const listed = await handleFakeCalls(
			on,
			new URL(`http://x/calls?credentialId=${c.credentialId}`),
		);
		const body = (await listed.json()) as {
			calls: { call: string; outcome: string; credentialId: string }[];
		};
		expect(body.calls.map((call) => [call.call, call.outcome])).toEqual([
			["refresh", "reconnect"],
			["refresh", "ok"],
		]);
		expect(JSON.stringify(body)).not.toContain(c.secret.refreshToken);
	});

	it("GET calls without a filter lists calls of every credential", async () => {
		const adapter = getAdapter("fake", on);
		const a = cred();
		const b = cred();
		await adapter.listAccounts(ctx(), a, "fake");
		await adapter.listAccounts(ctx(), b, "fake");
		const body = (await (
			await handleFakeCalls(on, new URL("http://x/calls"))
		).json()) as {
			calls: { credentialId: string }[];
		};
		const ids = body.calls.map((call) => call.credentialId);
		expect(ids).toContain(a.credentialId);
		expect(ids).toContain(b.credentialId);
	});

	it("sets the fake Buffer plan limit and refuses a bad one", async () => {
		const ok = await handleFakeFaults(
			on,
			faultsRequest({ bufferPlanLimit: 5 }),
		);
		expect(ok.status).toBe(200);
		const bad = await handleFakeFaults(
			on,
			faultsRequest({ bufferPlanLimit: -1 }),
		);
		expect(bad.status).toBe(400);
		await handleFakeFaults(on, faultsRequest({ bufferPlanLimit: 3 }));
	});

	it("a retryable fault makes the next refresh retryable", async () => {
		const adapter = getAdapter("fake", on);
		await handleFakeFaults(on, faultsRequest({ refresh: "retryable" }));
		await expect(adapter.refresh?.(ctx(), cred())).rejects.toBeInstanceOf(
			RetryableError,
		);
	});

	it("expireAccess makes the credential's access token fail at once", async () => {
		const adapter = getAdapter("fake", on);
		const c = cred();
		const set = await handleFakeFaults(
			on,
			faultsRequest({ expireAccess: c.credentialId }),
		);
		expect(set.status).toBe(200);
		await expect(adapter.listAccounts(ctx(), c, "fake")).rejects.toBeInstanceOf(
			ReconnectNeededError,
		);
	});

	it.each([
		["not json", "nope"],
		["an unknown call", { login: "ok" }],
		["an unknown result", { refresh: "boom" }],
		["an empty object", {}],
		["a bad credential id", { expireAccess: "a:b" }],
		["an array", []],
	])("POST faults with %s is 400", async (_label, body) => {
		expect((await handleFakeFaults(on, faultsRequest(body))).status).toBe(400);
	});

	it("GET calls with a bad credential id is 400", async () => {
		expect(
			(await handleFakeCalls(on, new URL("http://x/calls?credentialId=a:b")))
				.status,
		).toBe(400);
	});
});

describe("POST /__dev/fake-platform/use", () => {
	const postUse = (body: unknown) =>
		new Request("http://localhost:5173/__dev/fake-platform/use", {
			method: "POST",
			body: typeof body === "string" ? body : JSON.stringify(body),
		});
	const signedIn = async () => ({ workspaceId: crypto.randomUUID() });
	const run = (e: typeof on, body: unknown, requireSession = signedIn) =>
		withStepDb(
			{ connectionString: env.DATABASE_URL, wsProxy: env.DB_WS_PROXY },
			() => handleFakeUse({ env: e, request: postUse(body), requireSession }),
		);

	it.each([
		["unset", off],
		["0", zero],
	])("is 404 with DEV_ROUTES %s", async (_label, e) => {
		const response = await run(e, { channelId: crypto.randomUUID() });
		expect(response.status).toBe(404);
	});

	it("is 401 without a session", async () => {
		const response = await run(
			on,
			{ channelId: crypto.randomUUID() },
			async () => {
				throw new UnauthenticatedError();
			},
		);
		expect(response.status).toBe(401);
	});

	it.each([
		["not json", "nope"],
		["no channel id", {}],
		["a bad channel id", { channelId: "x" }],
		["an extra field", { channelId: crypto.randomUUID(), workspaceId: "w" }],
	])("is 400 with %s", async (_label, body) => {
		expect((await run(on, body)).status).toBe(400);
	});

	it("answers with the error class name for a channel outside the workspace", async () => {
		const response = await run(on, { channelId: crypto.randomUUID() });
		expect(await response.json()).toEqual({ outcome: "ChannelNotFoundError" });
	});
});
