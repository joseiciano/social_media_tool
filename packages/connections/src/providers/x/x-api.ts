import { z } from "zod";
import type { AdapterCtx } from "../../contract/types";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	type TypedError,
	UnknownOutcomeError,
} from "../../errors";
import {
	CREDITS_EXHAUSTED_MESSAGE,
	checkSpend,
	recordSpend,
	type XCost,
} from "./spend";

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
	/** A call that costs money: the limit is checked before it and the cost is added after X answers well. */
	cost?: XCost;
};

/**
 * One call to X through `ctx.fetch`: https and a known X host only, and no redirect is followed. A network
 * failure is a `RetryableError`. Every call of this folder goes through here.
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
	creates = false,
): Promise<z.infer<T>> {
	const unreadable = (): TypedError =>
		creates
			? new UnknownOutcomeError({
					message: "X accepted the request but its answer could not be read.",
				})
			: new PermanentError({
					message: "X sent an answer we could not read.",
					userMessage: "X sent an answer we could not read. Try again later.",
				});
	let body: unknown;
	try {
		body = await response.json();
	} catch {
		throw unreadable();
	}
	const parsed = schema.safeParse(body);
	if (!parsed.success) throw unreadable();
	return parsed.data;
}
type ErrorHook = (
	response: Response,
) => Promise<TypedError | undefined> | TypedError | undefined;

const CREDITS_BODY = /credit|usage/i;
const MAX_BODY_CHARS = 4096;

/** X's out-of-credits answer: `402`, or a `403` or `429` whose body names credits or usage. The body is only tested, never copied. */
async function creditsExhausted(response: Response): Promise<boolean> {
	if (response.status === 402) return true;
	if (response.status !== 403 && response.status !== 429) return false;
	try {
		const text = (await response.clone().text()).slice(0, MAX_BODY_CHARS);
		return CREDITS_BODY.test(text);
	} catch {
		return false;
	}
}

async function failureOf(
	ctx: AdapterCtx,
	request: XRequest,
	response: Response,
): Promise<TypedError> {
	if (await creditsExhausted(response)) {
		ctx.log("x_credits_exhausted", { status: response.status });
		return new PermanentError({
			message: CREDITS_EXHAUSTED_MESSAGE,
			userMessage: CREDITS_EXHAUSTED_MESSAGE,
		});
	}
	return typedErrorOfResponse(response, {
		connecting: request.connecting ?? false,
		now: ctx.now(),
	});
}

/** The limit check, then the call. A call with a `cost` at or above its limit throws before any request is made. */
async function sendX(ctx: AdapterCtx, request: XRequest): Promise<Response> {
	if (request.cost) {
		await checkSpend(ctx, request.cost, {
			connecting: request.connecting ?? false,
		});
	}
	return xFetch(ctx, request);
}

async function recordCost(ctx: AdapterCtx, request: XRequest): Promise<void> {
	if (request.cost) await recordSpend(ctx, request.cost);
}

/** Sends one request to X, maps a failed answer to a typed error and parses a good one with `schema`. `onError` may supply the error first (for example `invalid_grant`). */
export async function callX<T extends z.ZodType>(
	ctx: AdapterCtx,
	request: XRequest,
	schema: T,
	onError?: ErrorHook,
): Promise<z.infer<T>> {
	const response = await sendX(ctx, request);
	if (!response.ok) {
		const failure = await failureOf(ctx, request, response);
		const credits = failure.message === CREDITS_EXHAUSTED_MESSAGE;
		const custom = credits ? undefined : await onError?.(response);
		await response.body?.cancel();
		throw custom ?? failure;
	}
	await recordCost(ctx, request);
	return parseX(response, schema, request.creates);
}

/** Like `callX` for a call whose answer body is not needed. `isDone` says a failed answer still means the work is done. */
export async function callXIgnoringBody(
	ctx: AdapterCtx,
	request: XRequest,
	isDone?: (response: Response) => Promise<boolean>,
): Promise<void> {
	const response = await sendX(ctx, request);
	if (
		!response.ok &&
		((await creditsExhausted(response)) || !(await isDone?.(response)))
	) {
		const failure = await failureOf(ctx, request, response);
		await response.body?.cancel();
		throw failure;
	}
	if (response.ok) await recordCost(ctx, request);
	await response.body?.cancel();
}
