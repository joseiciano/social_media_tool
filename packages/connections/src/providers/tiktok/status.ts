import { z } from "zod";
import type { AdapterCtx } from "../../contract/types";
import { PermanentError } from "../../errors";
import { postIdsOf, quotePostIds } from "./big-ids";
import { publishErrorOf } from "./errors";
import { failureOfReason } from "./fail-reasons";
import { bearerAuthorization, callTikTok, STATUS_URL } from "./tiktok-api";

/** The waits before status 1 to 4; every later wait is 5 minutes. */
const FIRST_WAITS_SECONDS = [15, 30, 60, 120];
const LATER_WAIT_SECONDS = 300;
/** The waits add up to at most this long, then the post counts as not finished. */
export const MAX_PROCESSING_SECONDS = 3600;

/** The wait before status check `n` (1 based). */
export function statusWaitSeconds(n: number): number {
	return FIRST_WAITS_SECONDS[n - 1] ?? LATER_WAIT_SECONDS;
}

/** How many status checks fit in `MAX_PROCESSING_SECONDS` of waiting. */
export function statusChecksAllowed(): number {
	let total = 0;
	let n = 0;
	while (total + statusWaitSeconds(n + 1) <= MAX_PROCESSING_SECONDS) {
		n++;
		total += statusWaitSeconds(n);
	}
	return n;
}

const StatusAnswer = z.object({
	data: z.object({
		status: z.string(),
		fail_reason: z.string().optional(),
		publicaly_available_post_id: z.unknown().optional(),
		publicly_available_post_id: z.unknown().optional(),
	}),
});

export type PublishState =
	| { state: "processing" }
	| { state: "complete"; postId: string | null };

const CONTINUING = new Set([
	"PROCESSING_UPLOAD",
	"PROCESSING_DOWNLOAD",
	"SEND_TO_USER_INBOX",
]);

/** One status check. `FAILED` throws the typed error of its `fail_reason`. */
export async function fetchStatus(
	ctx: AdapterCtx,
	accessToken: string,
	publishId: string,
): Promise<PublishState> {
	const answer = await callTikTok(
		ctx,
		{
			url: STATUS_URL,
			method: "POST",
			headers: {
				authorization: bearerAuthorization(accessToken),
				"content-type": "application/json; charset=UTF-8",
			},
			body: JSON.stringify({ publish_id: publishId }),
			prepareText: quotePostIds,
		},
		StatusAnswer,
		(response, reason) => publishErrorOf(ctx, response, reason),
	);
	const { status, fail_reason: reason } = answer.data;
	if (status === "PUBLISH_COMPLETE") {
		const ids = postIdsOf(
			answer.data.publicaly_available_post_id ??
				answer.data.publicly_available_post_id,
		);
		return { state: "complete", postId: ids[0] ?? null };
	}
	if (status === "FAILED") throw failureOfReason(ctx, reason);
	if (CONTINUING.has(status)) return { state: "processing" };
	throw new PermanentError({
		message: "TikTok sent a post status we do not know.",
		userMessage:
			"TikTok sent a post status we could not read. Check TikTok before you retry.",
	});
}
