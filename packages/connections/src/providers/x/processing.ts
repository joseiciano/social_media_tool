import type { PublishCtx } from "../../contract/types";
import { PermanentError } from "../../errors";
import {
	MEDIA_UPLOAD_URL,
	type ProcessingInfo,
	StatusAnswer,
} from "./media-upload";
import { bearerAuthorization, callX } from "./x-api";

/** The longest the job waits for X to process the video. */
export const MAX_PROCESSING_SECONDS = 30 * 60;
const FIRST_WAIT_SECONDS = 5;
const LAST_WAIT_SECONDS = 60;

export const PROCESSING_TIMEOUT_MESSAGE =
	"X did not finish processing this video within 30 minutes. Check X before you retry.";
export const GENERIC_PROCESSING_FAILURE = "X could not process this video.";

/** A plain-data processing state, safe to save as a step result. */
export type ProcessingState = {
	state: "pending" | "in_progress" | "succeeded";
	checkAfterSecs: number | null;
};

/** Seconds to wait before poll `n` (1-based): `check_after_secs`, but at least 5 s, growing by half per poll, at most 60 s. */
export function processingWaitSeconds(
	n: number,
	checkAfterSecs: number | null,
): number {
	const floor = Math.min(
		LAST_WAIT_SECONDS,
		Math.ceil(FIRST_WAIT_SECONDS * 1.5 ** (n - 1)),
	);
	return Math.min(
		LAST_WAIT_SECONDS,
		Math.max(floor, Math.ceil(checkAfterSecs ?? 0)),
	);
}

const SENTENCES: Record<string, string> = {
	invalidmedia: "X rejected this video file.",
	unsupportedmedia: "X does not support this video format.",
	invalidinput: "X rejected this video file.",
	internalerror: "X had a problem processing this video. Try again later.",
	timeout: "X took too long to process this video. Try again later.",
};

const ERROR_NAME = /^[A-Za-z]{1,40}$/;

/** X's error name is X's text: log it only when it is one plain word, so nothing that looks like a token is copied. */
function safeLog(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	return ERROR_NAME.test(value) ? value : "other";
}

/** The short sentence for X's processing error. An unknown code gives the generic sentence and goes to a log, not to the user. */
export function failureSentence(
	ctx: PublishCtx,
	error: ProcessingInfo["error"],
): string {
	const key = (error?.name ?? "").replace(/[^A-Za-z]/g, "").toLowerCase();
	const known = SENTENCES[key];
	if (known) return known;
	ctx.log("x_media_processing_failed", {
		code: error?.code,
		name: safeLog(error?.name),
	});
	return GENERIC_PROCESSING_FAILURE;
}

/** The state of X's answer: `failed` is a `PermanentError`; no info means X has nothing to process. */
export function stateOf(
	ctx: PublishCtx,
	info: ProcessingInfo | undefined,
): ProcessingState {
	if (!info) return { state: "succeeded", checkAfterSecs: null };
	if (info.state === "failed") {
		const sentence = failureSentence(ctx, info.error);
		throw new PermanentError({
			message: "X could not process the video.",
			userMessage: sentence,
		});
	}
	return { state: info.state, checkAfterSecs: info.check_after_secs ?? null };
}

/** `GET /2/media/upload?command=STATUS&media_id=<id>`. */
export async function fetchProcessing(
	ctx: PublishCtx,
	accessToken: string,
	mediaId: string,
): Promise<ProcessingState> {
	const url = `${MEDIA_UPLOAD_URL}?command=STATUS&media_id=${encodeURIComponent(mediaId)}`;
	const answer = await callX(
		ctx,
		{ url, headers: { authorization: bearerAuthorization(accessToken) } },
		StatusAnswer,
	);
	return stateOf(ctx, answer.data.processing_info);
}
