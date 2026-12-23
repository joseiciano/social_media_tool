import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import {
	API_URL,
	callBuffer,
	callToken,
	clientOf,
	typedErrorOfMutation,
} from "./buffer-api";
import { bufferCtx, bufferEnv } from "./test-support";

const Data = z.object({ ok: z.boolean() });
const request = {
	accessToken: "secret-access-token",
	query: "query Ping { ok }",
	operation: "Ping",
};

const answering = (response: () => Response) =>
	bufferCtx({ fetch: (async () => response()) as unknown as typeof fetch });
const failing = () =>
	bufferCtx({
		fetch: (async () => {
			throw new TypeError("network");
		}) as unknown as typeof fetch,
	});
const gql = (body: unknown, status = 200, headers?: Record<string, string>) =>
	Response.json(body, { status, ...(headers ? { headers } : {}) });

async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
	try {
		await run();
	} catch (error) {
		return error;
	}
	throw new Error("expected a throw");
}

describe("callBuffer", () => {
	it("posts the operation with the bearer token and parses data", async () => {
		const seen: Request[] = [];
		const ctx = bufferCtx({
			fetch: (async (input: Request) => {
				seen.push(input);
				return gql({ data: { ok: true } });
			}) as unknown as typeof fetch,
		});
		expect(await callBuffer(ctx, request, Data)).toEqual({ ok: true });
		const sent = seen[0];
		expect(sent?.url).toBe(new URL(API_URL).href);
		expect(sent?.redirect).toBe("manual");
		expect(sent?.headers.get("authorization")).toBe(
			"Bearer secret-access-token",
		);
		expect(await sent?.json()).toMatchObject({ operationName: "Ping" });
	});

	it("maps a network error: read retryable, create unknown", async () => {
		expect(
			await errorOf(() => callBuffer(failing(), request, Data)),
		).toBeInstanceOf(RetryableError);
		expect(
			await errorOf(() =>
				callBuffer(failing(), { ...request, creates: true }, Data),
			),
		).toBeInstanceOf(UnknownOutcomeError);
	});

	it("maps HTTP statuses", async () => {
		const logs: Array<[string, Record<string, unknown> | undefined]> = [];
		const rate = bufferCtx({
			fetch: (async () =>
				new Response("slow", {
					status: 429,
					headers: {
						"retry-after": "7",
						ratelimit: '"15min";r=0;t=300',
						"ratelimit-policy": '"15min";q=100;w=900',
					},
				})) as unknown as typeof fetch,
			log: (msg, fields) => logs.push([msg, fields]),
		});
		const limited = await errorOf(() => callBuffer(rate, request, Data));
		expect(limited).toBeInstanceOf(RetryableError);
		expect((limited as RetryableError).retryAfterSeconds).toBe(7);
		expect(logs).toEqual([
			[
				"buffer_rate_limited",
				{
					status: 429,
					rateLimit: '"15min";r=0;t=300',
					rateLimitPolicy: '"15min";q=100;w=900',
					retryAfter: "7",
				},
			],
		]);
		const noHeader = answering(() => new Response("", { status: 429 }));
		expect(
			(
				(await errorOf(() =>
					callBuffer(noHeader, request, Data),
				)) as RetryableError
			).retryAfterSeconds,
		).toBe(60);
		const unauthorized = answering(() => new Response("", { status: 401 }));
		expect(
			await errorOf(() => callBuffer(unauthorized, request, Data)),
		).toBeInstanceOf(ReconnectNeededError);
		expect(
			await errorOf(() =>
				callBuffer(unauthorized, { ...request, connecting: true }, Data),
			),
		).toBeInstanceOf(PermanentError);
		const server = answering(() => new Response("", { status: 503 }));
		expect(
			await errorOf(() => callBuffer(server, request, Data)),
		).toBeInstanceOf(RetryableError);
		expect(
			await errorOf(() =>
				callBuffer(server, { ...request, creates: true }, Data),
			),
		).toBeInstanceOf(UnknownOutcomeError);
		const bad = answering(() => new Response("", { status: 400 }));
		expect(await errorOf(() => callBuffer(bad, request, Data))).toBeInstanceOf(
			PermanentError,
		);
	});

	it("refuses a redirect and a host that is not Buffer", async () => {
		const redirect = answering(
			() =>
				new Response(null, {
					status: 302,
					headers: { location: "https://elsewhere.invalid/" },
				}),
		);
		expect(
			await errorOf(() => callBuffer(redirect, request, Data)),
		).toBeInstanceOf(PermanentError);
	});

	it("maps GraphQL errors by code", async () => {
		const withCode = (code: string, extra: Record<string, unknown> = {}) =>
			answering(() =>
				gql({
					data: null,
					errors: [
						{ message: "Buffer says no", extensions: { code, ...extra } },
					],
				}),
			);
		expect(
			await errorOf(() => callBuffer(withCode("UNAUTHORIZED"), request, Data)),
		).toBeInstanceOf(ReconnectNeededError);
		expect(
			await errorOf(() =>
				callBuffer(
					withCode("UNAUTHORIZED"),
					{ ...request, connecting: true },
					Data,
				),
			),
		).toBeInstanceOf(PermanentError);
		const limited = await errorOf(() =>
			callBuffer(
				withCode("RATE_LIMIT_EXCEEDED", { retryAfterSeconds: 12 }),
				request,
				Data,
			),
		);
		expect((limited as RetryableError).retryAfterSeconds).toBe(12);
		expect(
			await errorOf(() => callBuffer(withCode("UNEXPECTED"), request, Data)),
		).toBeInstanceOf(RetryableError);
		expect(
			await errorOf(() =>
				callBuffer(withCode("UNEXPECTED"), { ...request, creates: true }, Data),
			),
		).toBeInstanceOf(UnknownOutcomeError);
		const forbidden = await errorOf(() =>
			callBuffer(withCode("FORBIDDEN"), request, Data),
		);
		expect(forbidden).toBeInstanceOf(PermanentError);
		expect((forbidden as PermanentError).userMessage).toBe("Buffer says no");
	});

	it("treats an answer it cannot read as permanent, or unknown for a create", async () => {
		for (const response of [
			() => new Response("not json", { status: 200 }),
			() => gql({ data: { ok: "yes" } }),
			() => gql([1]),
		]) {
			const ctx = answering(response);
			expect(
				await errorOf(() => callBuffer(ctx, request, Data)),
			).toBeInstanceOf(PermanentError);
			expect(
				await errorOf(() =>
					callBuffer(ctx, { ...request, creates: true }, Data),
				),
			).toBeInstanceOf(UnknownOutcomeError);
		}
	});

	it("never puts the token in an error", async () => {
		const ctx = answering(
			() => new Response("secret-access-token", { status: 400 }),
		);
		const error = await errorOf(() => callBuffer(ctx, request, Data));
		expect(String((error as Error).message)).not.toContain(
			"secret-access-token",
		);
	});
});

describe("typedErrorOfMutation", () => {
	it("maps UnauthorizedError to reconnect and others to permanent with Buffer's message", () => {
		expect(
			typedErrorOfMutation({ typename: "UnauthorizedError", message: "x" }),
		).toBeInstanceOf(ReconnectNeededError);
		const permanent = typedErrorOfMutation({
			typename: "InvalidInputError",
			message: "Title too long",
		});
		expect(permanent).toBeInstanceOf(PermanentError);
		expect((permanent as PermanentError).userMessage).toBe("Title too long");
		expect(
			(
				typedErrorOfMutation({
					typename: "LimitReachedError",
					message: "",
				}) as PermanentError
			).userMessage,
		).toBe("Buffer refused the request.");
	});
});

describe("callToken and clientOf", () => {
	it("needs both client values", () => {
		expect(clientOf(bufferCtx())).toEqual({
			id: bufferEnv.BUFFER_CLIENT_ID,
			secret: bufferEnv.BUFFER_CLIENT_SECRET,
		});
		expect(() =>
			clientOf(
				bufferCtx({
					env: { ...bufferEnv, BUFFER_CLIENT_SECRET: "" } as Env,
				}),
			),
		).toThrow(PermanentError);
	});

	it("maps token endpoint failures and unreadable answers", async () => {
		const form = new URLSearchParams({ grant_type: "refresh_token" });
		const schema = z.object({ access_token: z.string() });
		const status = async (code: number) =>
			errorOf(() =>
				callToken(
					answering(() => new Response("{}", { status: code })),
					form,
					schema,
					{
						connecting: false,
					},
				),
			);
		expect(await status(429)).toBeInstanceOf(RetryableError);
		expect(await status(500)).toBeInstanceOf(RetryableError);
		expect(await status(401)).toBeInstanceOf(ReconnectNeededError);
		expect(await status(400)).toBeInstanceOf(PermanentError);
		expect(
			await errorOf(() =>
				callToken(
					answering(() => Response.json({ other: 1 })),
					form,
					schema,
					{ connecting: true },
				),
			),
		).toBeInstanceOf(PermanentError);
		expect(
			await errorOf(() =>
				callToken(failing(), form, schema, { connecting: true }),
			),
		).toBeInstanceOf(RetryableError);
	});
});
