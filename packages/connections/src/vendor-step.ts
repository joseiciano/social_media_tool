import type { JobContext } from "@app/jobs";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "./errors";

/** The slice of the job that `vendorStep` needs. */
export type VendorStepJob = Pick<JobContext, "step" | "sleep" | "log">;

/** A wait longer than this many seconds sleeps between steps instead of retrying inside the step. */
export const LONG_WAIT_SECONDS = 600;
/** After this many long waits the last error is thrown. */
export const MAX_LONG_WAITS = 3;
const MAX_SLEEP_SECONDS = 364 * 24 * 3600;

type Outcome<T> =
	| { kind: "value"; value: T }
	| { kind: "wait"; seconds: number; message: string }
	| { kind: "permanent"; message: string; userMessage: string }
	| { kind: "reconnect"; message: string }
	| { kind: "unknown"; message: string };

type RunStep = <R>(name: string, callback: () => Promise<R>) => Promise<R>;

/**
 * Runs `fn` as a Workflow step with the vendor wait rules.
 *
 * A `RetryableError` with no `retryAfterSeconds`, or 600 seconds or less, is thrown inside the step,
 * so the normal step retry handles it. Longer than 600 seconds, the step returns the wait as a value,
 * the job sleeps (`<name> wait <n>`) and `fn` runs again in `<name> #<n+1>`. After 3 long waits the
 * last `RetryableError` is thrown. `PermanentError`, `ReconnectNeededError` and `UnknownOutcomeError`
 * are never retried: they leave the step as values and are thrown again here, with their own class.
 * Step names depend only on `name` and the wait count, so a replay finds the same steps.
 */
export async function vendorStep<T>(
	job: VendorStepJob,
	name: string,
	fn: () => Promise<T>,
): Promise<T> {
	// A step result is JSON, so `T` is serializable by contract; the generic cannot prove it.
	const runStep = job.step as unknown as RunStep;
	for (let waits = 0; ; waits++) {
		const stepName = waits === 0 ? name : `${name} #${waits + 1}`;
		const outcome = await runStep<Outcome<T>>(stepName, () => attempt(fn));
		switch (outcome.kind) {
			case "value":
				return outcome.value;
			case "permanent":
				throw new PermanentError(outcome);
			case "reconnect":
				throw new ReconnectNeededError(outcome);
			case "unknown":
				throw new UnknownOutcomeError(outcome);
			case "wait": {
				const seconds = Math.min(Math.ceil(outcome.seconds), MAX_SLEEP_SECONDS);
				if (waits >= MAX_LONG_WAITS) {
					job.log("vendor_wait_exhausted", { step: name, seconds });
					throw new RetryableError({
						message: outcome.message,
						retryAfterSeconds: outcome.seconds,
					});
				}
				job.log("vendor_wait", { step: name, seconds });
				await job.sleep(`${name} wait ${waits + 1}`, `${seconds} seconds`);
			}
		}
	}
}

async function attempt<T>(fn: () => Promise<T>): Promise<Outcome<T>> {
	try {
		return { kind: "value", value: await fn() };
	} catch (error) {
		if (error instanceof PermanentError) {
			return {
				kind: "permanent",
				message: error.message,
				userMessage: error.userMessage,
			};
		}
		if (error instanceof ReconnectNeededError) {
			return { kind: "reconnect", message: error.message };
		}
		if (error instanceof UnknownOutcomeError) {
			return { kind: "unknown", message: error.message };
		}
		if (
			error instanceof RetryableError &&
			error.retryAfterSeconds !== undefined &&
			error.retryAfterSeconds > LONG_WAIT_SECONDS
		) {
			return {
				kind: "wait",
				seconds: Math.min(error.retryAfterSeconds, MAX_SLEEP_SECONDS),
				message: error.message,
			};
		}
		throw error;
	}
}
