import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "@app/connections";
import type { PostErrorKind } from "./post-store";
import { VIDEO_MISSING_MESSAGE } from "./video-proxy";

/** What the post ends as when the platform call did not return a result. Plain data: a step input. */
export type FailedOutcome = {
	errorKind: PostErrorKind;
	errorMessage: string;
	/** The platform rejected the sign-in: `finish` marks the credential `reconnect_needed`. */
	reconnect: boolean;
};

export type OutcomeContext = {
	/** Display name, for example "Instagram". */
	platformName: string;
	/** The account handle, for example "@brand". */
	handle: string;
};

/** The one sentence per failure class (CON-005). */
export const reconnectMessage = ({ platformName, handle }: OutcomeContext) =>
	`Sign-in expired. Reconnect ${platformName} (${handle}), then retry.`;
export const unknownOutcomeMessage = ({ platformName }: OutcomeContext) =>
	`We do not know if this post was published. Check ${platformName} before you retry.`;
export const stoppedMessage = ({ platformName }: OutcomeContext) =>
	`Publishing stopped after several tries. ${platformName} may or may not have the post. Check ${platformName}, then retry.`;
export const busyMessage = ({ platformName }: OutcomeContext) =>
	`${platformName} was busy for too long. Check ${platformName}, then retry.`;

export const VIDEO_MISSING_OUTCOME: FailedOutcome = {
	errorKind: "video_missing",
	errorMessage: VIDEO_MISSING_MESSAGE,
	reconnect: false,
};

/**
 * Maps the error out of the publish call to the end state. The vendor message is never used:
 * only a `PermanentError`'s `userMessage` and the fixed sentences reach the post.
 * An untyped error is what is left after the runner's step retries ran out, so the safe reading is `stopped`.
 */
export function outcomeOf(
	error: unknown,
	context: OutcomeContext,
): FailedOutcome {
	if (error instanceof PermanentError) {
		if (error.userMessage === VIDEO_MISSING_MESSAGE) {
			return VIDEO_MISSING_OUTCOME;
		}
		return {
			errorKind: "permanent",
			errorMessage: error.userMessage,
			reconnect: false,
		};
	}
	if (error instanceof ReconnectNeededError) {
		return {
			errorKind: "reconnect_needed",
			errorMessage: reconnectMessage(context),
			reconnect: true,
		};
	}
	if (error instanceof UnknownOutcomeError) {
		return {
			errorKind: "unknown_outcome",
			errorMessage: unknownOutcomeMessage(context),
			reconnect: false,
		};
	}
	if (error instanceof RetryableError) {
		return {
			errorKind: "stopped",
			errorMessage: busyMessage(context),
			reconnect: false,
		};
	}
	return {
		errorKind: "stopped",
		errorMessage: stoppedMessage(context),
		reconnect: false,
	};
}
