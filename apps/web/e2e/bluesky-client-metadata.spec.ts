import { expect, test } from "@playwright/test";

// Needs BLUESKY_CLIENT_PRIVATE_JWK in .dev.vars (copied from .dev.vars.example); the route is 404 without it.
// BETTER_AUTH_URL is http://localhost:4173 here, so this checks loopback mode.
test("the Web Worker serves Bluesky client metadata without a redirect or a private key field", async ({
	request,
}) => {
	const response = await request.get("/connect/bluesky/client-metadata.json", {
		maxRedirects: 0,
	});
	expect(response.status()).toBe(200);
	expect(response.headers()["content-type"]).toContain("application/json");
	const text = await response.text();
	const body = JSON.parse(text) as {
		client_id: string;
		scope: string;
		redirect_uris: string[];
	};
	expect(body.scope).toBe("atproto transition:generic");
	expect(body.redirect_uris).toEqual([
		"http://127.0.0.1:4173/connect/bluesky/callback",
	]);
	expect(new URL(body.client_id).origin).toBe("http://localhost");
	expect(text).not.toMatch(/"(d|p|q|dp|dq|qi)"\s*:/);
});
