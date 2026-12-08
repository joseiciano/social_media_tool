type ErrorOptions = { cause?: unknown };

/** Safe to try again: a network error before the request left, a 429, a 5xx on a read, a vendor "processing" state. */
export class RetryableError extends Error {
	readonly retryAfterSeconds: number | undefined;

	constructor(
		input: { message: string; retryAfterSeconds?: number },
		options?: ErrorOptions,
	) {
		super(input.message, options);
		this.name = "RetryableError";
		this.retryAfterSeconds = input.retryAfterSeconds;
	}
}

/** Retrying does not help. `userMessage` is shown to the user as written. */
export class PermanentError extends Error {
	readonly userMessage: string;

	constructor(
		input: { message: string; userMessage: string },
		options?: ErrorOptions,
	) {
		super(input.message, options);
		this.name = "PermanentError";
		this.userMessage = input.userMessage;
	}
}

/** The vendor rejected the token, or refresh failed with `invalid_grant` or the vendor's equivalent. */
export class ReconnectNeededError extends Error {
	constructor(input: { message: string }, options?: ErrorOptions) {
		super(input.message, options);
		this.name = "ReconnectNeededError";
	}
}

/** A create or delete request may have reached the vendor. Never retried, so a post is never published twice. */
export class UnknownOutcomeError extends Error {
	constructor(input: { message: string }, options?: ErrorOptions) {
		super(input.message, options);
		this.name = "UnknownOutcomeError";
	}
}

export type TypedError =
	| RetryableError
	| PermanentError
	| ReconnectNeededError
	| UnknownOutcomeError;

export function isTypedError(error: unknown): error is TypedError {
	return (
		error instanceof RetryableError ||
		error instanceof PermanentError ||
		error instanceof ReconnectNeededError ||
		error instanceof UnknownOutcomeError
	);
}

/**
 * Maps any thrown value to a typed error. A typed error passes through. Any other error is
 * `RetryableError` for a read and `UnknownOutcomeError` for the final create or delete step.
 * The message of the original error is not copied; it stays in `cause`.
 */
export function classifyError(
	error: unknown,
	options: { creates: boolean },
): TypedError {
	if (isTypedError(error)) return error;
	if (options.creates) {
		return new UnknownOutcomeError(
			{ message: "The request may have reached the platform." },
			{ cause: error },
		);
	}
	return new RetryableError(
		{ message: "The request failed before a result came back." },
		{ cause: error },
	);
}
