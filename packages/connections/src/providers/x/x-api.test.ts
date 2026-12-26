import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import { xCtx } from "./test-support";
import { callX, callXIgnoringBody, typedErrorOfResponse } from "./x-api";

const NOW = new Date("2026-12-01T00:00:00Z");
const map = (
	status: number,
	headers: Record<string, string> = {},
	connecting = false,
) =>
	typedErrorOfResponse(new Response("secret body", { status, headers }), {
		connecting,
		now: NOW,
	});

describe("typedErrorOfResponse", () => {
	it("maps 401 to reconnect on a saved sign-in and to a permanent error while connecting", () => {
		expect(map(401)).toBeInstanceOf(ReconnectNeededError);
		expect(map(401, {}, true)).toBeInstanceOf(PermanentError);
	});

	it("maps 429 to retryable with retry-after, else the seconds to x-rate-limit-reset, else 60", () => {
		expect(map(429, { "retry-after": "12" })).toMatchObject({
			retryAfterSeconds: 12,
		});
		const reset = String(NOW.getTime() / 1000 + 90);
		expect(map(429, { "x-rate-limit-reset": reset })).toMatchObject({
			retryAfterSeconds: 90,
		});
		expect(
			map(429, { "x-rate-limit-reset": String(NOW.getTime() / 1000 - 5) }),
		).toMatchObject({ retryAfterSeconds: 1 });
		expect(map(429)).toMatchObject({ retryAfterSeconds: 60 });
		expect(map(429)).toBeInstanceOf(RetryableError);
	});

	it("maps 5xx to retryable and other 4xx to a permanent error without X's body", () => {
		expect(map(500)).toBeInstanceOf(RetryableError);
		expect(map(503)).toBeInstanceOf(RetryableError);
		for (const status of [400, 403, 404, 422]) {
			const error = map(status);
			expect(error).toBeInstanceOf(PermanentError);
			expect(error.message).not.toContain("secret body");
			expect((error as PermanentError).userMessage).not.toContain(
				"secret body",
			);
		}
	});
});

describe("callX", () => {
	const request = { url: "https://api.x.com/2/users/me" };
	const ok = (body: unknown) =>
		xCtx({ fetch: (async () => Response.json(body)) as typeof fetch });

	it("parses a good answer and rejects one in another shape", async () => {
		const schema = z.object({ a: z.number() });
		await expect(callX(ok({ a: 1 }), request, schema)).resolves.toEqual({
			a: 1,
		});
		await expect(callX(ok({ a: "x" }), request, schema)).rejects.toBeInstanceOf(
			PermanentError,
		);
		const notJson = xCtx({
			fetch: (async () => new Response("<html>")) as typeof fetch,
		});
		await expect(callX(notJson, request, schema)).rejects.toBeInstanceOf(
			PermanentError,
		);
	});

	it("refuses a host that is not X and never calls fetch", async () => {
		let called = false;
		const ctx = xCtx({
			fetch: (async () => {
				called = true;
				return new Response("{}");
			}) as typeof fetch,
		});
		for (const url of [
			"https://evil.example/2/users/me",
			"http://api.x.com/2/users/me",
			"https://api.x.com.evil.example/2",
		]) {
			await expect(callX(ctx, { url }, z.unknown())).rejects.toBeInstanceOf(
				PermanentError,
			);
		}
		expect(called).toBe(false);
	});

	it("does not follow a redirect", async () => {
		let seen: Request | undefined;
		const ctx = xCtx({
			fetch: (async (input: RequestInfo | URL) => {
				seen = input as Request;
				return new Response(null, {
					status: 302,
					headers: { location: "https://evil.example/" },
				});
			}) as typeof fetch,
		});
		await expect(callX(ctx, request, z.unknown())).rejects.toBeInstanceOf(
			PermanentError,
		);
		expect(seen?.redirect).toBe("manual");
	});

	it("turns a network failure into retryable, or into an unknown outcome for a call that creates", async () => {
		const ctx = xCtx({
			fetch: (async () => {
				throw new TypeError("fetch failed");
			}) as typeof fetch,
		});
		await expect(callX(ctx, request, z.unknown())).rejects.toBeInstanceOf(
			RetryableError,
		);
		await expect(
			callXIgnoringBody(ctx, { ...request, creates: true }),
		).rejects.toBeInstanceOf(UnknownOutcomeError);
	});
});
