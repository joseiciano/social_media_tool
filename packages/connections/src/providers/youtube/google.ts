import { z } from "zod";
import type { AdapterCtx } from "../../contract/types";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	type TypedError,
} from "../../errors";
import {
	DAILY_QUOTA_REASONS,
	QUOTA_WAIT_MESSAGE,
	secondsUntilPacificMidnight,
} from "./quota";

export const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels";
export const VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";
export const ANALYTICS_URL =
	"https://youtubeanalytics.googleapis.com/v2/reports";
export const UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos";

/** The only hosts a call may reach. Every URL in this folder is a fixed constant; this is a second guard. */
const GOOGLE_HOSTS = new Set([
	"accounts.google.com",
	"oauth2.googleapis.com",
	"www.googleapis.com",
	"upload.googleapis.com",
	"youtube.googleapis.com",
	"youtubeanalytics.googleapis.com",
]);

const DEFAULT_RETRY_SECONDS = 60;
const RATE_LIMIT_RETRY_SECONDS = 3600;
const RATE_LIMIT_REASONS = new Set([
	"rateLimitExceeded",
	"userRateLimitExceeded",
]);

export const SIGN_IN_FAILED =
	"Google did not accept the sign-in. Try connecting again.";

function refuse(message: string): PermanentError {
	return new PermanentError({ message, userMessage: SIGN_IN_FAILED });
}

/**
 * One call to Google through `ctx.fetch`: https and a known Google host only, and no redirect is
 * followed. A network failure is a `RetryableError`. The caller reads the status.
 * `resumeIncomplete` lets a `308` through: on a resumable upload it means "continue", not a redirect.
 */
export async function googleFetch(
	ctx: AdapterCtx,
	url: string,
	init: RequestInit = {},
	options: { resumeIncomplete?: boolean } = {},
): Promise<Response> {
	const target = new URL(url);
	if (target.protocol !== "https:" || !GOOGLE_HOSTS.has(target.hostname)) {
		throw refuse("A call to a host that is not Google was refused.");
	}
	let response: Response;
	try {
		response = await ctx.fetch(
			new Request(target, { ...init, redirect: "manual" }),
		);
	} catch {
		throw new RetryableError({ message: "Google could not be reached." });
	}
	if (
		response.status >= 300 &&
		response.status < 400 &&
		!(options.resumeIncomplete && response.status === 308)
	) {
		await response.body?.cancel();
		throw refuse("Google answered with a redirect.");
	}
	return response;
}

function retryAfterOf(headers: Headers): number | undefined {
	const after = Number(headers.get("retry-after"));
	if (headers.has("retry-after") && Number.isFinite(after) && after >= 0) {
		return Math.ceil(after);
	}
	return undefined;
}

const ErrorBody = z.object({
	error: z.union([
		z.string(),
		z.object({
			errors: z.array(z.object({ reason: z.string().optional() })).optional(),
		}),
	]),
});

/** The vendor reason of a failed answer ("invalid_grant", "quotaExceeded"), or undefined. The body is never copied into a message. */
export async function reasonOf(
	response: Response,
): Promise<string | undefined> {
	try {
		const parsed = ErrorBody.safeParse(await response.json());
		if (!parsed.success) return undefined;
		const { error } = parsed.data;
		return typeof error === "string" ? error : error.errors?.[0]?.reason;
	} catch {
		return undefined;
	}
}

/**
 * The typed error of a failed Google answer (CON-012). A daily quota 403 waits until the next midnight Pacific time (CON-008). While `connecting`, a 401 or 403 is a
 * `PermanentError` (there is no saved sign-in to renew yet); on a saved sign-in it is `ReconnectNeededError`.
 */
export async function typedErrorOfResponse(
	response: Response,
	options: { connecting: boolean; now?: Date },
): Promise<TypedError> {
	const { status } = response;
	if (status === 429) {
		return new RetryableError({
			message: "Google asked us to slow down.",
			retryAfterSeconds:
				retryAfterOf(response.headers) ?? DEFAULT_RETRY_SECONDS,
		});
	}
	if (status >= 500) {
		return new RetryableError({ message: "Google had a server error." });
	}
	const reason = await reasonOf(response);
	if (status === 403 && reason && DAILY_QUOTA_REASONS.has(reason)) {
		return new RetryableError({
			message: QUOTA_WAIT_MESSAGE,
			retryAfterSeconds: secondsUntilPacificMidnight(options.now ?? new Date()),
		});
	}
	if (status === 403 && reason && RATE_LIMIT_REASONS.has(reason)) {
		return new RetryableError({
			message: "Google says the rate limit is reached.",
			retryAfterSeconds:
				retryAfterOf(response.headers) ?? RATE_LIMIT_RETRY_SECONDS,
		});
	}
	if (status === 401 || status === 403) {
		return options.connecting
			? refuse(`Google refused the sign-in with status ${status}.`)
			: new ReconnectNeededError({
					message: "Google rejected the saved sign-in.",
				});
	}
	return new PermanentError({
		message: `Google refused the request with status ${status}.`,
		userMessage: options.connecting
			? SIGN_IN_FAILED
			: "Google refused the request.",
	});
}

/** Parses a Google answer with `schema`; an unreadable answer is a `PermanentError`. */
export async function parseGoogle<T extends z.ZodType>(
	response: Response,
	schema: T,
): Promise<z.infer<T>> {
	let body: unknown;
	try {
		body = await response.json();
	} catch {
		throw new PermanentError({
			message: "Google sent an answer that is not JSON.",
			userMessage: "Google sent an answer we could not read. Try again later.",
		});
	}
	const parsed = schema.safeParse(body);
	if (!parsed.success) {
		throw new PermanentError({
			message: "Google sent an answer in an unexpected shape.",
			userMessage: "Google sent an answer we could not read. Try again later.",
		});
	}
	return parsed.data;
}
