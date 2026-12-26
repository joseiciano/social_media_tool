import { z } from "zod";
import type { AdapterCtx } from "../../contract/types";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	type TypedError,
	UnknownOutcomeError,
} from "../../errors";

export const AUTH_URL = "https://auth.buffer.com/auth";
export const TOKEN_URL = "https://auth.buffer.com/token";
export const API_URL = "https://api.buffer.com";

/** The only hosts a call may reach. Every URL in this folder is a fixed constant; this is a second guard. */
const BUFFER_HOSTS = new Set(["auth.buffer.com", "api.buffer.com"]);

const DEFAULT_RETRY_SECONDS = 60;

export const SIGN_IN_NOT_COMPLETED = "Buffer sign-in was not completed.";
export const SIGN_IN_FAILED =
	"Buffer did not accept the sign-in. Try connecting again.";
export const NO_LONG_LIVED_ACCESS =
	"Buffer did not grant long-lived access. Nothing was connected.";
export const NOT_SET_UP = "Buffer is not set up on this server.";

const PLAIN_WORD = /^[A-Za-z0-9_]{1,64}$/;
const URL_IN_TEXT = /\bhttps?:\/\/\S+/gi;
const MIN_SECRET_LENGTH = 6;

/** A vendor word that is safe in a log or message: one plain word, else `other`. Buffer's type names and codes are free text. */
export function plainWord(value: string | undefined): string {
	return value !== undefined && PLAIN_WORD.test(value) ? value : "other";
}

/**
 * Buffer's free text with every link and every given secret taken out. A Buffer reason can repeat the public video
 * link (a failed fetch) or a token; the text is shown to the user and may reach a log.
 */
export function hideSecrets(
	text: string,
	secrets: readonly (string | undefined)[],
): string {
	let hidden = text.replace(URL_IN_TEXT, "[link]");
	for (const secret of secrets) {
		if (secret && secret.length >= MIN_SECRET_LENGTH) {
			hidden = hidden.split(secret).join("[removed]");
		}
	}
	return hidden;
}

/** What a Buffer call must keep out of any text it shows: the token it sent and the app's client secret. */
export function secretsOf(
	ctx: AdapterCtx,
	accessToken: string,
): Array<string | undefined> {
	return [accessToken, ctx.env.BUFFER_CLIENT_SECRET];
}

function refuse(message: string): PermanentError {
	return new PermanentError({ message, userMessage: SIGN_IN_FAILED });
}

/** The app's id and secret from the Worker env, or a `PermanentError` when Buffer is not set up. */
export function clientOf(ctx: AdapterCtx): { id: string; secret: string } {
	const id = ctx.env.BUFFER_CLIENT_ID;
	const secret = ctx.env.BUFFER_CLIENT_SECRET;
	if (!id || !secret) {
		throw new PermanentError({ message: NOT_SET_UP, userMessage: NOT_SET_UP });
	}
	return { id, secret };
}

type BufferRequest = {
	url: string;
	method?: "GET" | "POST";
	headers?: Record<string, string>;
	body?: BodyInit;
	/** True for a call that makes something at Buffer: a lost answer is then `UnknownOutcomeError`, not a retry. */
	creates?: boolean;
};

/**
 * One call to Buffer through `ctx.fetch`: https and a known Buffer host only, and no redirect is followed. A network
 * failure is a `RetryableError` (`UnknownOutcomeError` for a create). Every call of this folder goes through here.
 */
async function bufferFetch(
	ctx: AdapterCtx,
	request: BufferRequest,
): Promise<Response> {
	const target = new URL(request.url);
	if (target.protocol !== "https:" || !BUFFER_HOSTS.has(target.hostname)) {
		throw refuse("A call to a host that is not Buffer was refused.");
	}
	let response: Response;
	try {
		response = await ctx.fetch(
			new Request(target, {
				method: request.method ?? "POST",
				...(request.headers ? { headers: request.headers } : {}),
				...(request.body !== undefined ? { body: request.body } : {}),
				redirect: "manual",
			}),
		);
	} catch {
		throw request.creates
			? new UnknownOutcomeError({ message: "Buffer could not be reached." })
			: new RetryableError({ message: "Buffer could not be reached." });
	}
	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel();
		throw refuse("Buffer answered with a redirect.");
	}
	return response;
}

function retryAfterOf(headers: Headers): number {
	const after = Number(headers.get("retry-after"));
	if (headers.has("retry-after") && Number.isFinite(after) && after >= 0) {
		return Math.ceil(after);
	}
	return DEFAULT_RETRY_SECONDS;
}

/** A header value cut to a short, plain form before it is logged. */
function plainHeader(value: string | null): string | null {
	if (value === null) return null;
	return /^[\w\s=;,."-]{0,200}$/.test(value) ? value : "other";
}

function rateLimited(ctx: AdapterCtx, response: Response): RetryableError {
	ctx.log("buffer_rate_limited", {
		status: response.status,
		rateLimit: plainHeader(response.headers.get("ratelimit")),
		rateLimitPolicy: plainHeader(response.headers.get("ratelimit-policy")),
		retryAfter: plainHeader(response.headers.get("retry-after")),
	});
	return new RetryableError({
		message: "Buffer asked us to slow down.",
		retryAfterSeconds: retryAfterOf(response.headers),
	});
}

/** The typed error of a failed Buffer HTTP answer (CON-001). The body is never copied into a message. */
export function typedErrorOfResponse(
	ctx: AdapterCtx,
	response: Response,
	options: { connecting: boolean; creates: boolean },
): TypedError {
	const { status } = response;
	if (status === 429) return rateLimited(ctx, response);
	if (status >= 500) {
		return options.creates
			? new UnknownOutcomeError({ message: "Buffer had a server error." })
			: new RetryableError({ message: "Buffer had a server error." });
	}
	if (status === 401) {
		return options.connecting
			? refuse("Buffer refused the sign-in with status 401.")
			: new ReconnectNeededError({
					message: "Buffer rejected the saved sign-in.",
				});
	}
	return new PermanentError({
		message: `Buffer refused the request with status ${status}.`,
		userMessage: options.connecting
			? SIGN_IN_FAILED
			: "Buffer refused the request.",
	});
}

const ErrorBody = z.object({ error: z.string() });

/** The OAuth `error` code of a failed token answer ("invalid_grant"), or undefined. The body is never copied into a message. */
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

async function readJson(response: Response): Promise<unknown> {
	try {
		return await response.json();
	} catch {
		return undefined;
	}
}

function unreadable(creates: boolean): TypedError {
	return creates
		? new UnknownOutcomeError({
				message:
					"Buffer accepted the request but its answer could not be read.",
			})
		: new PermanentError({
				message: "Buffer sent an answer we could not read.",
				userMessage:
					"Buffer sent an answer we could not read. Try again later.",
			});
}

export function bearerAuthorization(accessToken: string): string {
	return `Bearer ${accessToken}`;
}

type TokenHook = (
	response: Response,
) => Promise<TypedError | undefined> | TypedError | undefined;

/**
 * One call to Buffer's token endpoint: a form post with the client id and secret in the body (Buffer's documented
 * shape). `onError` may supply the typed error of a failed answer first (for example `invalid_grant` on refresh).
 */
export async function callToken<T extends z.ZodType>(
	ctx: AdapterCtx,
	form: URLSearchParams,
	schema: T,
	options: { connecting: boolean; onError?: TokenHook },
): Promise<z.infer<T>> {
	const response = await bufferFetch(ctx, {
		url: TOKEN_URL,
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: form,
	});
	if (!response.ok) {
		const custom = await options.onError?.(response);
		const failure =
			custom ??
			typedErrorOfResponse(ctx, response, {
				connecting: options.connecting,
				creates: false,
			});
		await response.body?.cancel();
		throw failure;
	}
	const parsed = schema.safeParse(await readJson(response));
	if (!parsed.success) throw unreadable(false);
	return parsed.data;
}

export type GraphqlRequest = {
	accessToken: string;
	query: string;
	variables?: Record<string, unknown>;
	/** The GraphQL operation name. The fake vendor of the tests answers by it, and it is logged on a failure. */
	operation: string;
	/** True for a mutation that makes something at Buffer: a lost answer is then `UnknownOutcomeError`. */
	creates?: boolean;
	/** True while the user signs in: a `401` then is `PermanentError`, because there is no saved sign-in to renew. */
	connecting?: boolean;
};

const GraphqlErrors = z.array(
	z.object({
		message: z.string().optional(),
		extensions: z
			.object({
				code: z.string().optional(),
				retryAfterSeconds: z.number().nonnegative().optional(),
			})
			.optional(),
	}),
);
const Envelope = z.object({
	data: z.unknown().optional(),
	errors: GraphqlErrors.optional(),
});

function typedErrorOfGraphql(
	ctx: AdapterCtx,
	errors: z.infer<typeof GraphqlErrors>,
	request: GraphqlRequest,
): TypedError {
	const first = errors[0];
	const code = first?.extensions?.code;
	if (code === "UNAUTHORIZED") {
		return request.connecting
			? refuse("Buffer refused the sign-in.")
			: new ReconnectNeededError({
					message: "Buffer rejected the saved sign-in.",
				});
	}
	if (code === "RATE_LIMIT_EXCEEDED") {
		return new RetryableError({
			message: "Buffer asked us to slow down.",
			retryAfterSeconds:
				first?.extensions?.retryAfterSeconds ?? DEFAULT_RETRY_SECONDS,
		});
	}
	if (code === "UNEXPECTED") {
		return request.creates
			? new UnknownOutcomeError({ message: "Buffer had a server error." })
			: new RetryableError({ message: "Buffer had a server error." });
	}
	const shown = hideSecrets(
		first?.message ?? "",
		secretsOf(ctx, request.accessToken),
	).slice(0, 300);
	return new PermanentError({
		message: `Buffer answered with an error${code ? ` (${plainWord(code)})` : ""}.`,
		userMessage: shown || "Buffer refused the request.",
	});
}

/**
 * The typed error of a mutation's error member (`... on MutationError { message }`). `typename` is the member's
 * `__typename`: `UnauthorizedError` is a reconnect, every other one is permanent with Buffer's message (the post
 * was not made, so no outcome is unknown).
 */
export function typedErrorOfMutation(
	error: {
		typename: string;
		message: string;
	},
	hide: readonly (string | undefined)[] = [],
): TypedError {
	if (error.typename === "UnauthorizedError") {
		return new ReconnectNeededError({
			message: "Buffer rejected the saved sign-in.",
		});
	}
	return new PermanentError({
		message: `Buffer refused the request (${plainWord(error.typename)}).`,
		userMessage:
			hideSecrets(error.message, hide).slice(0, 300) ||
			"Buffer refused the request.",
	});
}

/**
 * One GraphQL call to `https://api.buffer.com` with the bearer token. The answer's `data` is parsed with `schema`.
 * HTTP failures and GraphQL `errors` map to typed errors; a typed mutation error is in `data`, so the caller's
 * schema carries it and it calls `typedErrorOfMutation`. Every Buffer API call of this folder goes through here.
 */
export async function callBuffer<T extends z.ZodType>(
	ctx: AdapterCtx,
	request: GraphqlRequest,
	schema: T,
): Promise<z.infer<T>> {
	const creates = request.creates ?? false;
	const response = await bufferFetch(ctx, {
		url: API_URL,
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: bearerAuthorization(request.accessToken),
		},
		body: JSON.stringify({
			operationName: request.operation,
			query: request.query,
			variables: request.variables ?? {},
		}),
		creates,
	});
	if (!response.ok) {
		const failure = typedErrorOfResponse(ctx, response, {
			connecting: request.connecting ?? false,
			creates,
		});
		await response.body?.cancel();
		throw failure;
	}
	const envelope = Envelope.safeParse(await readJson(response));
	if (!envelope.success) throw unreadable(creates);
	if (envelope.data.errors && envelope.data.errors.length > 0) {
		throw typedErrorOfGraphql(ctx, envelope.data.errors, request);
	}
	const parsed = schema.safeParse(envelope.data.data);
	if (!parsed.success) throw unreadable(creates);
	return parsed.data;
}

/** A Buffer object id: one token with no spaces. An id is logged and stored, so free text is refused. */
export const BufferId = z.string().regex(/^[\w.:=+/-]{1,128}$/);
