import { z } from "zod";
import type { AdapterCtx } from "../../contract/types";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	type TypedError,
	UnknownOutcomeError,
} from "../../errors";

export const AUTH_URL = "https://x.com/i/oauth2/authorize";
export const TOKEN_URL = "https://api.x.com/2/oauth2/token";
export const REVOKE_URL = "https://api.x.com/2/oauth2/revoke";
export const USERS_ME_URL = "https://api.x.com/2/users/me";

/** The only hosts a call may reach. Every URL in this folder is a fixed constant; this is a second guard. */
const X_HOSTS = new Set(["x.com", "api.x.com"]);

const DEFAULT_RETRY_SECONDS = 60;

export const SIGN_IN_NOT_COMPLETED = "X sign-in was not completed.";
export const SIGN_IN_FAILED =
	"X did not accept the sign-in. Try connecting again.";
export const NO_LONG_LIVED_ACCESS =
	"X did not grant long-lived access. Nothing was connected.";
export const NOT_SET_UP = "X is not set up on this server.";

function refuse(message: string): PermanentError {
	return new PermanentError({ message, userMessage: SIGN_IN_FAILED });
}

/** The app's id and secret from the Worker env, or a `PermanentError` when X is not set up. */
export function clientOf(ctx: AdapterCtx): { id: string; secret: string } {
	const id = ctx.env.X_CLIENT_ID;
	const secret = ctx.env.X_CLIENT_SECRET;
	if (!id || !secret) {
		throw new PermanentError({ message: NOT_SET_UP, userMessage: NOT_SET_UP });
	}
	return { id, secret };
}

/** `Authorization: Basic base64(client_id:client_secret)`, for the token and revoke calls of a confidential client. */
export function basicAuthorization(client: {
	id: string;
	secret: string;
}): string {
	return `Basic ${btoa(`${client.id}:${client.secret}`)}`;
}

export function bearerAuthorization(accessToken: string): string {
	return `Bearer ${accessToken}`;
}

export type XRequest = {
	url: string;
	method?: "GET" | "POST" | "DELETE";
	headers?: Record<string, string>;
	body?: BodyInit;
	/** True while the user signs in: a `401` then is `PermanentError`, because there is no saved sign-in to renew. */
	connecting?: boolean;
	/** True for a call that changes something at X: a lost answer is then `UnknownOutcomeError`, not a retry. */
	creates?: boolean;
};

/**
 * One call to X through `ctx.fetch`: https and a known X host only, and no redirect is followed. A network
 * failure is a `RetryableError`. Every call of this folder goes through here, so the spend guard of ticket 03 has one place to sit.
 */
async function xFetch(ctx: AdapterCtx, request: XRequest): Promise<Response> {
	const target = new URL(request.url);
	if (target.protocol !== "https:" || !X_HOSTS.has(target.hostname)) {
		throw refuse("A call to a host that is not X was refused.");
	}
	let response: Response;
	try {
		response = await ctx.fetch(
			new Request(target, {
				method: request.method ?? "GET",
				...(request.headers ? { headers: request.headers } : {}),
				...(request.body !== undefined ? { body: request.body } : {}),
				redirect: "manual",
			}),
		);
	} catch {
		throw request.creates
			? new UnknownOutcomeError({ message: "X could not be reached." })
			: new RetryableError({ message: "X could not be reached." });
	}
	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel();
		throw refuse("X answered with a redirect.");
	}
	return response;
}

function retryAfterOf(headers: Headers, now: Date): number {
	const after = Number(headers.get("retry-after"));
	if (headers.has("retry-after") && Number.isFinite(after) && after >= 0) {
		return Math.ceil(after);
	}
	const reset = Number(headers.get("x-rate-limit-reset"));
	if (headers.has("x-rate-limit-reset") && Number.isFinite(reset)) {
		return Math.max(1, Math.ceil(reset - now.getTime() / 1000));
	}
	return DEFAULT_RETRY_SECONDS;
}

const ErrorBody = z.object({ error: z.string() });

/** The OAuth `error` code of a failed answer ("invalid_grant"), or undefined. The body is never copied into a message. */
export async function reasonOf(
	response: Response,
): Promise<string | undefined> {
	try {
		const parsed = ErrorBody.safeParse(await response.clone().json());
		return parsed.success ? parsed.data.error : undefined;
	} catch {
		return undefined;
	}
}

/** The typed error of a failed X answer (CON-005). The answer's body is never copied into a message. */
export function typedErrorOfResponse(
	response: Response,
	options: { connecting: boolean; now: Date },
): TypedError {
	const { status } = response;
	if (status === 429) {
		return new RetryableError({
			message: "X asked us to slow down.",
			retryAfterSeconds: retryAfterOf(response.headers, options.now),
		});
	}
	if (status >= 500) {
		return new RetryableError({ message: "X had a server error." });
	}
	if (status === 401) {
		return options.connecting
			? refuse("X refused the sign-in with status 401.")
			: new ReconnectNeededError({
					message: "X rejected the saved sign-in.",
				});
	}
	return new PermanentError({
		message: `X refused the request with status ${status}.`,
		userMessage: options.connecting ? SIGN_IN_FAILED : "X refused the request.",
	});
}

/** Parses an X answer with `schema`; an unreadable answer is a `PermanentError`. */
async function parseX<T extends z.ZodType>(
	response: Response,
	schema: T,
): Promise<z.infer<T>> {
	let body: unknown;
	try {
		body = await response.json();
	} catch {
		throw new PermanentError({
			message: "X sent an answer that is not JSON.",
			userMessage: "X sent an answer we could not read. Try again later.",
		});
	}
	const parsed = schema.safeParse(body);
	if (!parsed.success) {
		throw new PermanentError({
			message: "X sent an answer in an unexpected shape.",
			userMessage: "X sent an answer we could not read. Try again later.",
		});
	}
	return parsed.data;
}

type ErrorHook = (
	response: Response,
) => Promise<TypedError | undefined> | TypedError | undefined;

function failureOf(
	ctx: AdapterCtx,
	request: XRequest,
	response: Response,
): TypedError {
	return typedErrorOfResponse(response, {
		connecting: request.connecting ?? false,
		now: ctx.now(),
	});
}

/** Sends one request to X, maps a failed answer to a typed error and parses a good one with `schema`. `onError` may supply the error first (for example `invalid_grant`). */
export async function callX<T extends z.ZodType>(
	ctx: AdapterCtx,
	request: XRequest,
	schema: T,
	onError?: ErrorHook,
): Promise<z.infer<T>> {
	const response = await xFetch(ctx, request);
	if (!response.ok) {
		const custom = await onError?.(response);
		await response.body?.cancel();
		throw custom ?? failureOf(ctx, request, response);
	}
	return parseX(response, schema);
}

/** Like `callX` for a call whose answer body is not needed. `isDone` says a failed answer still means the work is done. */
export async function callXIgnoringBody(
	ctx: AdapterCtx,
	request: XRequest,
	isDone?: (response: Response) => Promise<boolean>,
): Promise<void> {
	const response = await xFetch(ctx, request);
	if (!response.ok && !(await isDone?.(response))) {
		await response.body?.cancel();
		throw failureOf(ctx, request, response);
	}
	await response.body?.cancel();
}
