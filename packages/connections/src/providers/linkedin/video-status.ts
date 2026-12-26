import { z } from "zod";
import type { PublishCtx } from "../../contract/types";
import {
	linkedinFetch,
	parseLinkedin,
	REST_URL,
	typedErrorOfResponse,
} from "./http";
import { restHeaders } from "./version";

export const GENERIC_FAILURE = "LinkedIn could not process this video.";

/** Short sentences for the reasons LinkedIn names; any other reason gives `GENERIC_FAILURE`. */
const FAILURE_SENTENCES: Record<string, string> = {
	UNSUPPORTED_FORMAT: "LinkedIn does not support this video format.",
	INVALID_DURATION: "LinkedIn does not accept the length of this video.",
	FILE_TOO_LARGE: "LinkedIn says this video file is too large.",
};

export function failureSentence(reason: string | undefined): string {
	const key = (reason ?? "").trim().toUpperCase();
	return Object.hasOwn(FAILURE_SENTENCES, key)
		? (FAILURE_SENTENCES[key] ?? GENERIC_FAILURE)
		: GENERIC_FAILURE;
}

const VideoState = z.object({
	status: z.string().min(1).max(60),
	processingFailureReason: z.string().max(200).optional(),
});

export type VideoProgress =
	| { state: "available" }
	| { state: "processing" }
	| { state: "failed"; sentence: string };

/** `GET /rest/videos/<urn>`: where LinkedIn is with the video. Every status other than the two final ones means wait. */
export async function fetchVideoProgress(
	ctx: PublishCtx,
	accessToken: string,
	videoUrn: string,
): Promise<VideoProgress> {
	const response = await linkedinFetch(
		ctx,
		`${REST_URL}/videos/${encodeURIComponent(videoUrn)}`,
		{ method: "GET", headers: restHeaders(accessToken) },
	);
	if (!response.ok) {
		await response.body?.cancel();
		throw typedErrorOfResponse(response, { connecting: false, now: ctx.now() });
	}
	const body = await parseLinkedin(response, VideoState);
	if (body.status === "AVAILABLE") return { state: "available" };
	if (body.status === "PROCESSING_FAILED") {
		return {
			state: "failed",
			sentence: failureSentence(body.processingFailureReason),
		};
	}
	return { state: "processing" };
}
