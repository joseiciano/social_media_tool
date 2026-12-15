import { env } from "cloudflare:workers";
import { UnauthenticatedError } from "@app/auth";
import { describe, expect, it } from "vitest";
import { handleConnectCallback, handleConnectStart } from "./connect-handlers";

const on = { ...env, DEV_ROUTES: "1" };
const signedOut = () => Promise.reject(new UnauthenticatedError());

describe("connect routes", () => {
	it("send a signed-out callback to sign-in without the code and state", async () => {
		const request = new Request(
			"http://localhost:5173/connect/fake/callback?code=c&state=s",
		);
		const response = await handleConnectCallback({
			env: on,
			request,
			provider: "fake",
			requireSession: signedOut,
		});
		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe(
			`/sign-in?redirect=${encodeURIComponent("/channels")}`,
		);
	});

	it("start refuses an unconfigured provider with a /channels code", async () => {
		const response = await handleConnectStart({
			env: { ...env, DEV_ROUTES: undefined } as unknown as typeof on,
			request: new Request(
				"http://localhost:5173/connect/fake/start?profile=" +
					crypto.randomUUID(),
			),
			provider: "fake",
			requireSession: async () => ({
				userId: "u",
				workspaceId: crypto.randomUUID(),
			}),
		});
		expect(response.headers.get("location")).toBe(
			"/channels?result=not_configured&provider=fake",
		);
	});

	describe("start with a hint", () => {
		const session = async () => ({
			userId: "u",
			workspaceId: crypto.randomUUID(),
		});
		// Unconfigured providers end at "not_configured" before any database call, which still shows the hint gate was passed.
		const off = {
			...env,
			DEV_ROUTES: undefined,
			BLUESKY_CLIENT_PRIVATE_JWK: undefined,
			BETTER_AUTH_URL: "https://app.example.test",
		} as unknown as typeof on;
		const origin = "https://app.example.test";
		const start = (
			query: string,
			headers: Record<string, string> = {},
			provider = "bluesky",
		) =>
			handleConnectStart({
				env: off,
				request: new Request(
					`${origin}/connect/${provider}/start?profile=${crypto.randomUUID()}${query}`,
					{ headers },
				),
				provider,
				requireSession: session,
			});
		const refused = "/channels?result=failed&provider=bluesky";

		it("refuses a cross-site start", async () => {
			const response = await start("&hint=attacker.example", {
				"sec-fetch-site": "cross-site",
			});
			expect(response.headers.get("location")).toBe(refused);
		});

		it("refuses a cross-site start before the sign-in redirect, so the hint is never replayed", async () => {
			const response = await handleConnectStart({
				env: off,
				request: new Request(
					`${origin}/connect/bluesky/start?hint=attacker.example`,
					{
						headers: { "sec-fetch-site": "cross-site" },
					},
				),
				provider: "bluesky",
				requireSession: signedOut,
			});
			expect(response.headers.get("location")).toBe(refused);
		});

		it("refuses a duplicate hint whose first value is empty", async () => {
			for (const query of [
				"&hint=&hint=attacker.example",
				"&hint=attacker.example&hint=",
			]) {
				const response = await start(query, { "sec-fetch-site": "cross-site" });
				expect(response.headers.get("location")).toBe(refused);
			}
		});

		it("refuses a typed-in address and a start with no origin proof", async () => {
			for (const headers of [{ "sec-fetch-site": "none" }, {}] as Record<
				string,
				string
			>[]) {
				const response = await start("&hint=attacker.example", headers);
				expect(response.headers.get("location")).toBe(refused);
			}
		});

		it("falls back to Origin and Referer when Sec-Fetch-Site is missing", async () => {
			const evil = await start("&hint=attacker.example", {
				origin: "https://evil.example",
			});
			expect(evil.headers.get("location")).toBe(refused);
			const evilReferer = await start("&hint=attacker.example", {
				referer: "https://evil.example/page",
			});
			expect(evilReferer.headers.get("location")).toBe(refused);
			const own = await start("&hint=ada.bsky.social", {
				referer: `${origin}/channels`,
			});
			expect(own.headers.get("location")).toBe(
				"/channels?result=not_configured&provider=bluesky",
			);
		});

		it("lets a same-origin start through", async () => {
			const response = await start("&hint=ada.bsky.social", {
				"sec-fetch-site": "same-origin",
			});
			expect(response.status).toBe(302);
			expect(response.headers.get("location")).toBe(
				"/channels?result=not_configured&provider=bluesky",
			);
		});

		it("does not change a start without a hint, for any provider", async () => {
			for (const provider of ["fake", "bluesky"]) {
				for (const query of ["", "&hint="]) {
					const response = await start(query, {}, provider);
					expect(response.headers.get("location")).toBe(
						`/channels?result=not_configured&provider=${provider}`,
					);
				}
			}
		});
	});
});
