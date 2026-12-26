import {
	AuthMethodUnsatisfiableError,
	DidError,
	HandleResolverError,
	OAuthCallbackError,
	OAuthResolverError,
	TokenInvalidError,
	TokenRefreshError,
	TokenRevokedError,
} from "@atproto/oauth-client";
import {
	isTypedError,
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	type TypedError,
} from "../../errors";
import { type HttpFailure, retryAfterOf } from "./runtime";

const DEFAULT_RETRY_SECONDS = 60;

export const SIGN_IN_FAILED =
	"Bluesky did not accept the sign-in. Try connecting again.";
const NOT_FOUND =
	"We could not find that Bluesky account. Check the handle and try again.";

/** The mapping of one HTTP status or network failure, shared by every call (CON-009). */
export function typedErrorOfFailure(
	failure: HttpFailure,
	userMessage: string = SIGN_IN_FAILED,
): TypedError {
	if (failure.kind === "network") {
		return new RetryableError({ message: "Bluesky could not be reached." });
	}
	const { status } = failure;
	if (status === 401) {
		return new ReconnectNeededError({
			message: "Bluesky rejected the saved sign-in.",
		});
	}
	if (status === 429) {
		return new RetryableError({
			message: "Bluesky asked us to slow down.",
			retryAfterSeconds: failure.retryAfterSeconds ?? DEFAULT_RETRY_SECONDS,
		});
	}
	if (status >= 500) {
		return new RetryableError({ message: "Bluesky had a server error." });
	}
	return new PermanentError({
		message: `Bluesky refused the request with status ${status}.`,
		userMessage,
	});
}

function isLookupError(error: unknown): boolean {
	return (
		error instanceof OAuthResolverError ||
		error instanceof HandleResolverError ||
		error instanceof DidError
	);
}

/**
 * Maps whatever the library threw to a typed error. The message is a fixed sentence: it never
 * holds a token, DID, handle or key, and the original error is not attached.
 */
export function mapAuthError(
	error: unknown,
	lastFailure: HttpFailure | undefined,
): TypedError {
	if (isTypedError(error)) return error;
	if (lastFailure?.kind === "status" && lastFailure.status === 401) {
		return new PermanentError({
			message: "Bluesky refused the client sign-in.",
			userMessage: SIGN_IN_FAILED,
		});
	}
	if (lastFailure) {
		return typedErrorOfFailure(
			lastFailure,
			isLookupError(error) ? NOT_FOUND : SIGN_IN_FAILED,
		);
	}
	if (isLookupError(error)) {
		return new PermanentError({
			message: "The Bluesky handle did not resolve.",
			userMessage: NOT_FOUND,
		});
	}
	if (error instanceof OAuthCallbackError) {
		return new PermanentError({
			message: "The Bluesky sign-in callback was refused.",
			userMessage: SIGN_IN_FAILED,
		});
	}
	return new PermanentError({
		message: "The Bluesky sign-in failed.",
		userMessage: SIGN_IN_FAILED,
	});
}

/** Maps what an authenticated call threw: a lost session means reconnect, anything else by the last HTTP result. */
export function mapSessionError(
	error: unknown,
	lastFailure: HttpFailure | undefined,
): TypedError {
	if (isTypedError(error)) return error;
	if (
		error instanceof AuthMethodUnsatisfiableError ||
		error instanceof TokenInvalidError ||
		error instanceof TokenRevokedError ||
		error instanceof TokenRefreshError
	) {
		return new ReconnectNeededError({
			message: "The saved Bluesky sign-in is no longer valid.",
		});
	}
	if (lastFailure) return typedErrorOfFailure(lastFailure);
	if (error instanceof TypeError) {
		return new RetryableError({ message: "Bluesky could not be reached." });
	}
	return new PermanentError({
		message: "The Bluesky request failed.",
		userMessage: "Bluesky could not complete the request.",
	});
}

/** A typed error for a non-OK response from an authenticated call. */
export function typedErrorOfResponse(
	response: Response,
	nowMs: number,
	userMessage?: string,
): TypedError {
	return typedErrorOfFailure(
		{
			kind: "status",
			status: response.status,
			retryAfterSeconds: retryAfterOf(response.headers, nowMs),
		},
		userMessage,
	);
}
