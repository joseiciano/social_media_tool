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

/** A session YouTube forgets (404) starts again from byte 0, at most this many times. */
const MAX_SESSION_RESTARTS = 2;

/**
 * Before a part, a sign-in that ends within this time makes the adapter sleep once, so the job reruns
 * the body and reads a fresh credential. connections-core refreshes at 5 minutes; this is wider, so
 * the part that follows the sleep is not the one that finds the token dead.
 */
export const RENEW_SIGN_IN_WITHIN_MS = 10 * 60 * 1000;

function renewalDue(cred: Cred<YoutubeSecret>, now: Date): boolean {
	return (
		cred.accessExpiresAt !== null &&
		cred.accessExpiresAt.getTime() - now.getTime() < RENEW_SIGN_IN_WITHIN_MS
	);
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

	const begin = async (tag: string) =>
		(
			await ctx.step(`start upload${tag}`, () =>
				vendorCall(async () => ({
					sessionUri: await startSession(ctx, accessToken, {
						body,
						video,
						notifySubscribers: options.data.notifySubscribers,
					}),
				})),
			)
		).sessionUri;

	let session = 1;
	let tag = "";
	let sessionUri = await begin(tag);
	let part = 1;
	const maxSteps = (Math.ceil(video.sizeBytes / PART_BYTES) * 2 + 2) * 3;
	for (let used = 0; used < maxSteps; used++) {
		if (renewalDue(cred, ctx.now())) {
			await ctx.sleep(`renew sign-in ${part}${tag}`, 1);
		}
		const result = await ctx.step(`upload part ${part}${tag}`, () =>
			vendorCall(() => uploadPart(ctx, accessToken, { sessionUri, video })),
		);
		if (result.done) {
			return {
				externalPostId: result.videoId,
				url: videoUrlOf(result.videoId),
			};
		}
		if ("expired" in result) {
			if (session > MAX_SESSION_RESTARTS) {
				throw new PermanentError({
					message: "YouTube dropped the upload session again and again.",
					userMessage: "YouTube did not keep the upload session.",
				});
			}
			session++;
			tag = ` (session ${session})`;
			sessionUri = await begin(tag);
			part = 1;
			continue;
		}
		part++;
	}
	throw new PermanentError({
		message: "The upload did not finish after too many parts.",
		userMessage: "YouTube did not finish the upload.",
	});
}
