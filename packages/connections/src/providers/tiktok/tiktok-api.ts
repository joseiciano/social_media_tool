import { z } from "zod";
import type { AdapterCtx } from "../../contract/types";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	type TypedError,
	UnknownOutcomeError,
} from "../../errors";

export const AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";
export const TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
export const REVOKE_URL = "https://open.tiktokapis.com/v2/oauth/revoke/";
export const USER_INFO_URL = "https://open.tiktokapis.com/v2/user/info/";
export const CREATOR_INFO_URL =
	"https://open.tiktokapis.com/v2/post/publish/creator_info/query/";
export const INIT_URL =
	"https://open.tiktokapis.com/v2/post/publish/video/init/";
export const VIDEO_QUERY_URL = "https://open.tiktokapis.com/v2/video/query/";
export const STATUS_URL =
	"https://open.tiktokapis.com/v2/post/publish/status/fetch/";

/** The only hosts a call may reach. Every URL in this folder is a fixed constant; this is a second guard. */
const TIKTOK_HOSTS = new Set(["www.tiktok.com", "open.tiktokapis.com"]);

const DEFAULT_RETRY_SECONDS = 60;

export const SIGN_IN_NOT_COMPLETED = "TikTok sign-in was not completed.";
export const SIGN_IN_FAILED =
	"TikTok did not accept the sign-in. Try connecting again.";
export const NOT_SET_UP = "TikTok is not set up on this server.";

function refuse(message: string): PermanentError {
	return new PermanentError({ message, userMessage: SIGN_IN_FAILED });
}

/** The app's client key and secret from the Worker env, or a `PermanentError` when TikTok is not set up. */
export function clientOf(ctx: AdapterCtx): { key: string; secret: string } {
	const key = ctx.env.TIKTOK_CLIENT_KEY;
	const secret = ctx.env.TIKTOK_CLIENT_SECRET;
	if (!key || !secret) {
		throw new PermanentError({ message: NOT_SET_UP, userMessage: NOT_SET_UP });
	}
	return { key, secret };
}

export function bearerAuthorization(accessToken: string): string {
	return `Bearer ${accessToken}`;
}

export type TikTokRequest = {
	url: string;
	method?: "GET" | "POST" | "PUT";
	headers?: Record<string, string>;
	body?: BodyInit;
	/** True while the user signs in: a `401` then is `PermanentError`, because there is no saved sign-in to renew. */
	connecting?: boolean;
	/** True for a call that changes something at TikTok: a lost answer is then `UnknownOutcomeError`, not a retry. */
	creates?: boolean;
	/** Rewrites the raw answer text before `JSON.parse` (quoting ids above 2^53). */
	prepareText?: (text: string) => string;
};

/**
 * One call to TikTok through `ctx.fetch`: https and a known TikTok host only, and no redirect is followed. A network
 * failure is a `RetryableError`. Every call of this folder goes through here.
 */
async function tiktokFetch(
	ctx: AdapterCtx,
	request: TikTokRequest,
): Promise<Response> {
	const target = new URL(request.url);
	if (target.protocol !== "https:" || !TIKTOK_HOSTS.has(target.hostname)) {
		throw refuse("A call to a host that is not TikTok was refused.");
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
			? new UnknownOutcomeError({ message: "TikTok could not be reached." })
			: new RetryableError({ message: "TikTok could not be reached." });
	}
	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel();
		throw refuse("TikTok answered with a redirect.");
	}
	return response;
}

const OAuthErrorBody = z.object({ error: z.string() });
const ApiErrorBody = z.object({ error: z.object({ code: z.string() }) });

function codeOfBody(body: unknown): string | undefined {
	const oauth = OAuthErrorBody.safeParse(body);
	if (oauth.success) return oauth.data.error;
	const api = ApiErrorBody.safeParse(body);
	return api.success ? api.data.error.code : undefined;
}

/**
 * The error code of a failed answer: the OAuth `error` ("invalid_grant") or the API `error.code`
 * ("access_token_invalid"), or undefined. The body is never copied into a message.
 */
export async function reasonOf(
	response: Response,
): Promise<string | undefined> {
	try {
		return codeOfBody(await response.clone().json());
	} catch {
		return undefined;
	}
}

/** A reason that is safe to log or put in a message: one plain snake_case word, else `other`. TikTok's text is free-form. */
export function plainReason(reason: string | undefined): string {
	if (reason === undefined) return "none";
	return /^[a-z0-9_]{1,64}$/.test(reason) ? reason : "other";
}

function retryAfterOf(headers: Headers): number {
	const after = Number(headers.get("retry-after"));
	if (headers.get("retry-after") && Number.isFinite(after) && after > 0) {
		return Math.ceil(after);
	}
	return DEFAULT_RETRY_SECONDS;
}

/** The typed error of a failed TikTok answer. The answer's body is never copied into a message. */
export function typedErrorOfResponse(
	response: Response,
	options: { connecting: boolean; reason?: string | undefined },
): TypedError {
	const { status } = response;
	if (status === 429) {
		return new RetryableError({
			message: "TikTok asked us to slow down.",
			retryAfterSeconds: retryAfterOf(response.headers),
		});
	}
	if (status >= 500) {
		return new RetryableError({ message: "TikTok had a server error." });
	}
	if (status === 401 || options.reason === "access_token_invalid") {
		return options.connecting
			? refuse(`TikTok refused the sign-in with status ${status}.`)
			: new ReconnectNeededError({
					message: "TikTok rejected the saved sign-in.",
				});
	}
	return new PermanentError({
		message: `TikTok refused the request with status ${status}.`,
		userMessage: options.connecting
			? SIGN_IN_FAILED
			: "TikTok refused the request.",
	});
}

type ErrorHook = (
	response: Response,
	reason: string | undefined,
) => Promise<TypedError | undefined> | TypedError | undefined;

/** Parses a TikTok answer with `schema`; an unreadable answer is a `PermanentError` (`UnknownOutcomeError` for a create). */
async function parseTikTok<T extends z.ZodType>(
	response: Response,
	schema: T,
	creates: boolean,
	prepareText?: (text: string) => string,
): Promise<z.infer<T>> {
	const unreadable = (): TypedError =>
		creates
			? new UnknownOutcomeError({
					message:
						"TikTok accepted the request but its answer could not be read.",
				})
			: new PermanentError({
					message: "TikTok sent an answer we could not read.",
					userMessage:
						"TikTok sent an answer we could not read. Try again later.",
				});
	let body: unknown;
	try {
		const text = await response.text();
		body = JSON.parse(prepareText ? prepareText(text) : text);
	} catch {
		throw unreadable();
	}
	const parsed = schema.safeParse(body);
	if (!parsed.success) throw unreadable();
	return parsed.data;
}

/**
 * Sends one request to TikTok, maps a failed answer to a typed error and parses a good one with `schema`.
 * `onError` may supply the error first (for example `invalid_grant`). An answer with a good status whose
 * `error.code` is not `ok` counts as failed.
 */
export async function callTikTok<T extends z.ZodType>(
	ctx: AdapterCtx,
	request: TikTokRequest,
	schema: T,
	onError?: ErrorHook,
): Promise<z.infer<T>> {
	const response = await tiktokFetch(ctx, request);
	const connecting = request.connecting ?? false;
	if (!response.ok) {
		const reason = await reasonOf(response);
		const custom = await onError?.(response, reason);
		await response.body?.cancel();
		throw custom ?? typedErrorOfResponse(response, { connecting, reason });
	}
	const reason = await reasonOf(response);
	if (reason !== undefined && reason !== "ok") {
		const custom = await onError?.(response, reason);
		await response.body?.cancel();
		throw (
			custom ??
			typedErrorOfResponse(
				new Response(null, {
					status: reason === "rate_limit_exceeded" ? 429 : 400,
				}),
				{
					connecting,
					reason,
				},
			)
		);
	}
	return parseTikTok(
		response,
		schema,
		request.creates ?? false,
		request.prepareText,
	);
}

/** Like `callTikTok` for a call whose answer body is not needed. `isDone` says a failed answer still means the work is done. */
export async function callTikTokIgnoringBody(
	ctx: AdapterCtx,
	request: TikTokRequest,
	isDone?: (response: Response, reason: string | undefined) => boolean,
): Promise<void> {
	const response = await tiktokFetch(ctx, request);
	if (!response.ok) {
		const reason = await reasonOf(response);
		if (!isDone?.(response, reason)) {
			await response.body?.cancel();
			throw typedErrorOfResponse(response, {
				connecting: request.connecting ?? false,
				reason,
			});
		}
	}
	await response.body?.cancel();
}
