import type {
	Cred,
	PublishCtx,
	PublishInput,
	PublishResult,
} from "../../contract/types";
import { classifyError, PermanentError } from "../../errors";
import { YoutubePostOptions } from "./options";
import { PART_BYTES, startSession, uploadPart } from "./resumable";
import type { YoutubeSecret } from "./secret";
import { insertBodyOf, videoUrlOf } from "./video-resource";

/**
 * Runs one vendor step: a typed error leaves as it is, anything else is a read failure. Every step is
 * safe to run again (a session creates no video; a part first asks YouTube where to continue), so no
 * failure is `UnknownOutcome`.
 */
async function vendorCall<T>(call: () => Promise<T>): Promise<T> {
	try {
		return await call();
	} catch (error) {
		throw classifyError(error, { creates: false });
	}
}

/**
 * Publishes one video in steps: `start upload`, then `upload part <n>` until YouTube returns the video.
 * Step results are plain data. The session URI is a capability: it lives only in the step result and is
 * never logged.
 */
export async function publish(
	ctx: PublishCtx,
	input: PublishInput,
	cred: Cred<YoutubeSecret>,
): Promise<PublishResult> {
	const options = YoutubePostOptions.safeParse(input.options ?? {});
	if (!options.success) {
		throw new PermanentError({
			message: "The YouTube post options are not valid.",
			userMessage: "The YouTube post options are not valid.",
		});
	}
	const { video } = input;
	if (!Number.isSafeInteger(video.sizeBytes) || video.sizeBytes < 1) {
		throw new PermanentError({
			message: "The video has no bytes to upload.",
			userMessage: "The video is empty.",
		});
	}
	const { accessToken } = cred.secret;
	const body = insertBodyOf(input.caption, options.data);

	const { sessionUri } = await ctx.step("start upload", () =>
		vendorCall(async () => ({
			sessionUri: await startSession(ctx, accessToken, {
				body,
				video,
				notifySubscribers: options.data.notifySubscribers,
			}),
		})),
	);

	const maxParts = Math.ceil(video.sizeBytes / PART_BYTES) * 2 + 2;
	for (let part = 1; part <= maxParts; part++) {
		const result = await ctx.step(`upload part ${part}`, () =>
			vendorCall(() => uploadPart(ctx, accessToken, { sessionUri, video })),
		);
		if (result.done) {
			return {
				externalPostId: result.videoId,
				url: videoUrlOf(result.videoId),
			};
		}
	}
	throw new PermanentError({
		message: "The upload did not finish after too many parts.",
		userMessage: "YouTube did not finish the upload.",
	});
}
