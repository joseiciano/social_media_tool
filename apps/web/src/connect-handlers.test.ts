import { env } from "cloudflare:workers";
import { UnauthenticatedError } from "@app/auth";
import { describe, expect, it } from "vitest";
import { handleConnectCallback, handleConnectStart } from "./connect-handlers";

const on = { ...env, DEV_ROUTES: "1" };
const signedOut = () => Promise.reject(new UnauthenticatedError());

describe("connect routes", () => {
	it("send a signed-out visitor to sign-in, keeping the address", async () => {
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
			`/sign-in?redirect=${encodeURIComponent("/connect/fake/callback?code=c&state=s")}`,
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
});
