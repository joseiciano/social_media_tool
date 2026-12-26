import type { z } from "zod";
import type { AdapterCtx } from "../../contract/types";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	type TypedError,
} from "../../errors";

export const AUTH_URL = "https://www.linkedin.com/oauth/v2/authorization";
export const TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
export const USERINFO_URL = "https://api.linkedin.com/v2/userinfo";

export const REST_URL = "https://api.linkedin.com/rest";

/**
 * The hosts LinkedIn gives for a video upload. An upload URL comes from the vendor's answer, so it is
 * checked against this list (see `assertUploadUrl`) before any byte goes to it.
 */
export const LINKEDIN_UPLOAD_HOSTS: ReadonlySet<string> = new Set([
	"www.linkedin.com",
	"dms-uploads.linkedin.com",
]);

/** The only hosts a call may reach: LinkedIn's API and sign-in host, and the exact upload hosts. */
const LINKEDIN_HOSTS = new Set([
	"www.linkedin.com",
	"api.linkedin.com",
	...LINKEDIN_UPLOAD_HOSTS,
]);

export const SIGN_IN_FAILED =
	"LinkedIn did not accept the sign-in. Try connecting again.";

function refuse(message: string): PermanentError {
	return new PermanentError({ message, userMessage: SIGN_IN_FAILED });
}

/**
 * One call to LinkedIn through `ctx.fetch`: https and a known LinkedIn host only, and no redirect is
 * followed (a redirect could carry the token to another host). A network failure is a `RetryableError`.
 * The caller reads the status.
 */
export async function linkedinFetch(
	ctx: AdapterCtx,
	url: string,
	init: RequestInit = {},
): Promise<Response> {
	const target = new URL(url);
	if (target.protocol !== "https:" || !LINKEDIN_HOSTS.has(target.hostname)) {
		throw refuse("A call to a host that is not LinkedIn was refused.");
	}
	let response: Response;
	try {
		response = await ctx.fetch(
			new Request(target, { ...init, redirect: "manual" }),
		);
	} catch {
		throw new RetryableError({ message: "LinkedIn could not be reached." });
	}
	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel();
		throw refuse("LinkedIn answered with a redirect.");
	}
	return response;
}

/** Whole seconds from `now` to the next midnight UTC (at least 1): LinkedIn's daily limits reset then. */
export function secondsUntilMidnightUtc(now: Date): number {
	const next = Date.UTC(
		now.getUTCFullYear(),
		now.getUTCMonth(),
		now.getUTCDate() + 1,
	);
	return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

/**
 * The typed error of a failed LinkedIn answer (CON-010). A 429 waits until midnight UTC. While `connecting`,
 * a 401 or 403 is a `PermanentError` (there is no saved sign-in to renew yet); on a saved sign-in a 401 is
 * `ReconnectNeededError`. Error bodies are never copied into a message.
 */
export function typedErrorOfResponse(
	response: Response,
	options: { connecting: boolean; now?: Date },
): TypedError {
	const { status } = response;
	if (status === 429) {
		return new RetryableError({
			message: "LinkedIn asked us to slow down.",
			retryAfterSeconds: secondsUntilMidnightUtc(options.now ?? new Date()),
		});
	}
	if (status >= 500) {
		return new RetryableError({ message: "LinkedIn had a server error." });
	}
	if (status === 401) {
		return options.connecting
			? refuse("LinkedIn refused the sign-in with status 401.")
			: new ReconnectNeededError({
					message: "LinkedIn rejected the saved sign-in.",
				});
	}
	return new PermanentError({
		message: `LinkedIn refused the request with status ${status}.`,
		userMessage: options.connecting
			? SIGN_IN_FAILED
			: "LinkedIn refused the request.",
	});
}

/** Parses a LinkedIn answer with `schema`; an unreadable answer is a `PermanentError`. */
export async function parseLinkedin<T extends z.ZodType>(
	response: Response,
	schema: T,
): Promise<z.infer<T>> {
	let body: unknown;
	try {
		body = await response.json();
	} catch {
		throw new PermanentError({
			message: "LinkedIn sent an answer that is not JSON.",
			userMessage:
				"LinkedIn sent an answer we could not read. Try again later.",
		});
	}
	const parsed = schema.safeParse(body);
	if (!parsed.success) {
		throw new PermanentError({
			message: "LinkedIn sent an answer in an unexpected shape.",
			userMessage:
				"LinkedIn sent an answer we could not read. Try again later.",
		});
	}
	return parsed.data;
}
