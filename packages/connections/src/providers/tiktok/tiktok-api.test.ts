import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import { tiktokCtx } from "./test-support";
import {
	callTikTok,
	callTikTokIgnoringBody,
	typedErrorOfResponse,
} from "./tiktok-api";

const map = (
	status: number,
	headers: Record<string, string> = {},
	connecting = false,
	reason?: string,
) =>
	typedErrorOfResponse(new Response("secret body", { status, headers }), {
		connecting,
		reason,
	});

describe("typedErrorOfResponse", () => {
	it("maps 401 and access_token_invalid to reconnect on a saved sign-in and to a permanent error while connecting", () => {
		expect(map(401)).toBeInstanceOf(ReconnectNeededError);
		expect(map(400, {}, false, "access_token_invalid")).toBeInstanceOf(
			ReconnectNeededError,
		);
		expect(map(401, {}, true)).toBeInstanceOf(PermanentError);
	});

	it("maps 429 to retryable with retry-after, else 60 seconds", () => {
		expect(map(429, { "retry-after": "12" })).toMatchObject({
			retryAfterSeconds: 12,
		});
		expect(map(429)).toMatchObject({ retryAfterSeconds: 60 });
		expect(map(429, { "retry-after": "" })).toMatchObject({
			retryAfterSeconds: 60,
		});
		expect(map(429, { "retry-after": "0" })).toMatchObject({
			retryAfterSeconds: 60,
		});
		expect(map(429, { "retry-after": "soon" })).toMatchObject({
			retryAfterSeconds: 60,
		});
		expect(map(429)).toBeInstanceOf(RetryableError);
	});

	it("maps 5xx to retryable and other 4xx to a permanent error without TikTok's body", () => {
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

describe("callTikTok", () => {
	const request = { url: "https://open.tiktokapis.com/v2/user/info/" };
	const answering = (body: unknown, status = 200) =>
		tiktokCtx({
			fetch: (async () => Response.json(body, { status })) as typeof fetch,
		});

	it("parses a good answer and rejects one in another shape", async () => {
		const schema = z.object({ a: z.number() });
		await expect(
			callTikTok(answering({ a: 1 }), request, schema),
		).resolves.toEqual({ a: 1 });
		await expect(
			callTikTok(answering({ a: "x" }), request, schema),
		).rejects.toBeInstanceOf(PermanentError);
		const notJson = tiktokCtx({
			fetch: (async () => new Response("<html>")) as typeof fetch,
		});
		await expect(callTikTok(notJson, request, schema)).rejects.toBeInstanceOf(
			PermanentError,
		);
	});

	it("treats an answer whose error.code is not ok as failed, even with status 200", async () => {
		const schema = z.object({ a: z.number() });
		await expect(
			callTikTok(
				answering({ a: 1, error: { code: "access_token_invalid" } }),
				request,
				schema,
			),
		).rejects.toBeInstanceOf(ReconnectNeededError);
		await expect(
			callTikTok(
				answering({ a: 1, error: { code: "ok", message: "" } }),
				request,
				schema,
			),
		).resolves.toEqual({ a: 1 });
	});

	it("treats a body-level rate_limit_exceeded as retryable", async () => {
		await expect(
			callTikTok(
				answering({ error: { code: "rate_limit_exceeded" } }),
				request,
				z.object({}),
			),
		).rejects.toBeInstanceOf(RetryableError);
	});

	it("lets onError supply the error first, with the reason", async () => {
		const seen: Array<string | undefined> = [];
		await expect(
			callTikTok(
				answering({ error: "invalid_grant" }, 400),
				request,
				z.object({}),
				(_response, reason) => {
					seen.push(reason);
					return new ReconnectNeededError({ message: "gone" });
				},
			),
		).rejects.toBeInstanceOf(ReconnectNeededError);
		expect(seen).toEqual(["invalid_grant"]);
	});

	it("refuses a host that is not TikTok and never calls fetch", async () => {
		let called = false;
		const ctx = tiktokCtx({
			fetch: (async () => {
				called = true;
				return Response.json({});
			}) as typeof fetch,
		});
		for (const url of [
			"https://evil.example/v2/user/info/",
			"http://open.tiktokapis.com/v2/user/info/",
			"https://open.tiktokapis.com.evil.example/",
		]) {
			await expect(
				callTikTok(ctx, { url }, z.object({})),
			).rejects.toBeInstanceOf(PermanentError);
		}
		expect(called).toBe(false);
	});

	it("refuses a redirect and sends redirect: manual", async () => {
		let redirect: RequestRedirect | undefined;
		const ctx = tiktokCtx({
			fetch: (async (input: RequestInfo | URL) => {
				redirect = (input as Request).redirect;
				return new Response(null, {
					status: 302,
					headers: { location: "https://evil.example/" },
				});
			}) as typeof fetch,
		});
		await expect(callTikTok(ctx, request, z.object({}))).rejects.toBeInstanceOf(
			PermanentError,
		);
		expect(redirect).toBe("manual");
	});

	it("maps a network failure to retryable, or to unknown outcome for a create", async () => {
		const ctx = tiktokCtx({
			fetch: (async () => {
				throw new TypeError("fetch failed");
			}) as typeof fetch,
		});
		await expect(callTikTok(ctx, request, z.object({}))).rejects.toBeInstanceOf(
			RetryableError,
		);
		await expect(
			callTikTok(ctx, { ...request, creates: true }, z.object({})),
		).rejects.toBeInstanceOf(UnknownOutcomeError);
	});

	it("maps an unreadable good answer of a create to unknown outcome", async () => {
		const ctx = tiktokCtx({
			fetch: (async () => new Response("<html>")) as typeof fetch,
		});
		await expect(
			callTikTok(ctx, { ...request, creates: true }, z.object({})),
		).rejects.toBeInstanceOf(UnknownOutcomeError);
	});
});

describe("callTikTokIgnoringBody", () => {
	const request = { url: "https://open.tiktokapis.com/v2/oauth/revoke/" };
	const answering = (status: number, body: unknown = {}) =>
		tiktokCtx({
			fetch: (async () => Response.json(body, { status })) as typeof fetch,
		});

	it("resolves on a good answer and on a failure isDone accepts", async () => {
		await expect(
			callTikTokIgnoringBody(answering(200), request),
		).resolves.toBeUndefined();
		await expect(
			callTikTokIgnoringBody(
				answering(400, { error: "invalid_token" }),
				request,
				(_response, reason) => reason === "invalid_token",
			),
		).resolves.toBeUndefined();
	});

	it("throws the mapped error otherwise", async () => {
		await expect(
			callTikTokIgnoringBody(answering(500), request),
		).rejects.toBeInstanceOf(RetryableError);
		await expect(
			callTikTokIgnoringBody(answering(400), request, () => false),
		).rejects.toBeInstanceOf(PermanentError);
	});
});
